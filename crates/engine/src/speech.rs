//! Speech recognition for LilyDive: turns what the user says into text.
//!
//! The models are small, ship next to the app in the folder `speech`, and run on the CPU: one
//! Zipformer transducer for Vietnamese and one for English. Both hear every recording, and the
//! one that is surer of its words has understood it.
//!
//! The one for Vietnamese is VietASR, of 68 million parameters; of 80 FLEURS recordings (2,301
//! words) it got 8.7% of the words wrong. The one for English is an icefall Zipformer of 23
//! million parameters, with 13.1% of 60 recordings (1,261 words).

mod fbank;
mod transducer;
mod voice;

use crate::{cpu_threads, lock};
use ort::{
    environment::Environment,
    session::{RunOptions, Session, builder::GraphOptimizationLevel},
};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering::SeqCst},
    },
    thread,
};
use transducer::{Said, Tokens, Transducer};

/// The longest recording. LilyDive ends a request after 29 seconds.
const MAX_SAMPLES: usize = 30 * fbank::RATE;
const DETECTOR: &str = "silero-vad.onnx";
const PARTS: [&str; 4] = ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"];

/// The language of Studio's interface is likelier to be the one spoken. This much, on the scale of
/// [`transducer::Said::sure`], counts where both models are about as sure. Of 179 recordings,
/// most of one to two seconds, 175 went to the right model with it when they were in the expected
/// language, 153 when they were in the other, and 168 without it.
const EXPECTED: f64 = 0.033;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Language {
    Vietnamese,
    English,
}

impl Language {
    pub fn parse(code: &str) -> Option<Language> {
        match code {
            "vi" => Some(Language::Vietnamese),
            "en" => Some(Language::English),
            _ => None,
        }
    }

    fn file(self, part: &str) -> String {
        let code = match self {
            Language::Vietnamese => "vi",
            Language::English => "en",
        };
        format!("{code}-{part}")
    }
}

/// The words of the surer model.
fn choose(vietnamese: Said, english: Said, expected: Language) -> String {
    let lead = match expected {
        Language::Vietnamese => EXPECTED,
        Language::English => -EXPECTED,
    };
    if vietnamese.sure + lead >= english.sure {
        vietnamese.text
    } else {
        english.text
    }
}

struct Models {
    vietnamese: Transducer,
    english: Transducer,
}

pub(crate) struct Speech {
    dir: PathBuf,
    /// Open while the microphone is on, so that they need not load for every sentence.
    models: Mutex<Option<Models>>,
    /// Counts the recordings. A newer one ends the work on those before.
    newest: AtomicU64,
    /// Ends the first and longest part of that work, which cannot look at `newest`.
    encoding: Mutex<Option<Arc<RunOptions>>>,
    /// 2 MB, so it stays.
    detector: Mutex<Option<voice::Detector>>,
}

impl Speech {
    pub fn new(dir: PathBuf) -> Speech {
        Speech {
            dir,
            models: Mutex::new(None),
            newest: AtomicU64::new(0),
            encoding: Mutex::new(None),
            detector: Mutex::new(None),
        }
    }

    /// Whether the app came with all of the models.
    pub fn there(&self) -> bool {
        [Language::Vietnamese, Language::English]
            .into_iter()
            .flat_map(|language| PARTS.map(|part| language.file(part)))
            .chain([DETECTOR.to_string()])
            .all(|name| self.dir.join(name).is_file())
    }

    fn session(&self, env: &Environment, name: &str, threads: usize) -> Result<Session, String> {
        Session::builder(env)
            .map_err(|e| e.to_string())?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| e.to_string())?
            .with_intra_threads(threads)
            .map_err(|e| e.to_string())?
            .commit_from_file(self.dir.join(name))
            .map_err(|e| format!("{name}: {e}"))
    }

    fn load(&self, env: &Environment, language: Language) -> Result<Transducer, String> {
        let [encoder, decoder, joiner, tokens] = PARTS.map(|part| language.file(part));
        let text =
            fs::read_to_string(self.dir.join(&tokens)).map_err(|e| format!("{tokens}: {e}"))?;
        Ok(Transducer {
            encoder: self.session(env, &encoder, cpu_threads())?,
            // Too little work to share out.
            decoder: self.session(env, &decoder, 1)?,
            joiner: self.session(env, &joiner, 1)?,
            tokens: Tokens::parse(&text)?,
        })
    }

    /// Loads the models before the user speaks.
    pub fn open(&self, env: &Environment) -> Result<(), String> {
        let mut models = lock(&self.models);
        if models.is_none() {
            let (vietnamese, english) = thread::scope(|scope| {
                let english = scope.spawn(|| self.load(env, Language::English));
                (self.load(env, Language::Vietnamese), english.join())
            });
            *models = Some(Models {
                vietnamese: vietnamese?,
                english: english.map_err(|_| "Loading the speech model failed")??,
            });
        }
        Ok(())
    }

    /// Frees the models.
    pub fn close(&self) {
        self.overtake();
        *lock(&self.models) = None;
        if let Some(detector) = lock(&self.detector).as_mut() {
            detector.forget();
        }
    }

    /// Whether anyone spoke in these samples so far, and for how long they have been quiet.
    pub fn heard(&self, env: &Environment, samples: &[f32]) -> Result<voice::Heard, String> {
        let mut slot = lock(&self.detector);
        if slot.is_none() {
            *slot = Some(voice::Detector::new(self.session(env, DETECTOR, 1)?));
        }
        slot.as_mut().expect("opened above").hear(samples)
    }

    /// Ends the work on older recordings.
    fn overtake(&self) -> u64 {
        let turn = self.newest.fetch_add(1, SeqCst) + 1;
        if let Some(older) = lock(&self.encoding).as_ref() {
            let _ = older.terminate();
        }
        turn
    }

    /// Text of mono samples at [`fbank::RATE`]; none when nobody spoke, or when a newer recording
    /// came meanwhile. The models stay open for the next recording.
    pub fn listen(
        &self,
        env: &Environment,
        samples: &[f32],
        expected: Language,
    ) -> Result<Option<String>, String> {
        let turn = self.overtake();
        let late = || self.newest.load(SeqCst) != turn;
        let samples = &samples[..samples.len().min(MAX_SAMPLES)];
        let heard = self.heard(env, samples)?;
        if !heard.speech {
            return Ok(None);
        }
        // Neither model is at home in long quiet, which would then decide between them.
        let samples = &samples[heard.part];
        self.open(env)?;
        let mut slot = lock(&self.models);
        let Some(models) = slot.as_mut() else {
            // The microphone was turned off.
            return Ok(None);
        };
        let options = Arc::new(RunOptions::new().map_err(|e| e.to_string())?);
        *lock(&self.encoding) = Some(Arc::clone(&options));
        // A newer recording that came before the line above found nothing to end.
        let text = if late() {
            Ok(String::new())
        } else {
            let Models {
                vietnamese,
                english,
            } = models;
            let hear = |model: &mut Transducer| model.transcribe(samples, &options, &late);
            let (vietnamese, english) = thread::scope(|scope| {
                let english = scope.spawn(|| hear(english));
                (hear(vietnamese), english.join())
            });
            vietnamese.and_then(|vietnamese| {
                let english = english.map_err(|_| "Recognizing speech failed")??;
                Ok(choose(vietnamese, english, expected))
            })
        };
        *lock(&self.encoding) = None;
        if late() {
            return Ok(None);
        }
        Ok(Some(text?).filter(|text| text.chars().any(char::is_alphanumeric)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_models_are_there_only_when_all_files_are() {
        let dir = std::env::temp_dir().join(format!("lilyzono-speech-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let speech = Speech::new(dir.clone());
        let names = ["vi", "en"]
            .iter()
            .flat_map(|code| PARTS.map(|part| format!("{code}-{part}")));
        for name in names.chain([DETECTOR.to_string()]) {
            assert!(!speech.there(), "{name}");
            fs::write(dir.join(name), b"").unwrap();
        }
        assert!(speech.there());
        fs::remove_dir_all(dir).unwrap();
        assert!(!Speech::new("/nonexistent".into()).there());
    }

    #[test]
    fn the_surer_model_has_understood_it() {
        let said = |text: &str, sure| Said {
            text: text.into(),
            sure,
        };
        let pick = |vi, en, expected| choose(said("vi", vi), said("en", en), expected);
        for expected in [Language::Vietnamese, Language::English] {
            assert_eq!(pick(-0.02, -0.12, expected), "vi");
            assert_eq!(pick(-0.17, -0.05, expected), "en");
        }
        // About as sure.
        assert_eq!(pick(-0.05, -0.04, Language::Vietnamese), "vi");
        assert_eq!(pick(-0.04, -0.05, Language::English), "en");
    }

    #[test]
    fn only_the_languages_of_studio_are_known() {
        assert_eq!(Language::parse("vi"), Some(Language::Vietnamese));
        assert_eq!(Language::parse("en"), Some(Language::English));
        assert_eq!(Language::parse("ja"), None);
    }
}
