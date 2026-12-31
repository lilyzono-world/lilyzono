//! Speech recognition for LilyDive: turns what the user says into text.
//!
//! The models are TinyASR's, one for each language or few languages, and run on the CPU. Those for
//! Vietnamese and English ship next to the app in the folder `speech`, with a small model that
//! tells which of the two is spoken. The user can pick another language instead, whose model is
//! then downloaded once.
//!
//! Of 120 FLEURS recordings each, 7.5% of 3,339 Vietnamese and 8.5% of 2,532 English words came
//! out wrong.

mod models;
mod voice;

use crate::{cpu_threads, files, lock};
use flate2::read::GzDecoder;
use models::Model;
use serde_json::{Value, json};
use std::{
    fs::File,
    io::Read,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering::SeqCst},
    },
    thread,
};
use tinyasr::{DEFAULT_BEAM, DEFAULT_CONTEXT_SCORE, Files, Models, Transcription, Vad, lid};

/// Samples per second, mono.
const RATE: usize = tinyasr::SAMPLE_RATE as usize;
/// The longest recording. LilyDive ends a request after 29 seconds.
const MAX_SAMPLES: usize = 30 * RATE;
const DETECTOR: &str = "silero_vad.onnx.gz";
const TELLER: &str = "tinylid.bin.gz";

/// Quiet put around the speech. Without it before them, one-word requests such as "stop" and
/// "pause" came out empty.
const BEFORE: usize = RATE * 6 / 10;
const AFTER: usize = RATE / 2;

/// The language of Studio's interface is likelier to be the one spoken, so the other must be this
/// much likelier by its sound. Of 720 recordings of one to two seconds, 704 went to the right
/// model with it when they were in the expected language, and 647 when they were in the other.
const OTHER: f32 = 0.8;

/// What people say to Studio. The models hear these words more readily: of 60 spoken requests in
/// English 59 came out right with them and 57 without. Other sentences come out as well as before.
const VIETNAMESE: &[&str] = &[
    "quét thoại",
    "xóa chữ",
    "dàn chữ",
    "dịch trang",
    "dịch và dàn chữ",
    "xuất ảnh",
    "bản gốc",
    "bảng thoại",
    "đồng hành",
    "tắt micro",
    "hoàn tác",
    "lưu dự án",
    "thêm ảnh",
    "dừng lại",
    "tạm dừng",
    "làm tiếp",
    "Google Dịch",
    "cài đặt",
    "phóng to",
    "trang trước",
    "trang sau",
    "chế độ đọc",
];
const ENGLISH: &[&str] = &[
    "typeset",
    "clean text",
    "detect dialogue",
    "translate",
    "export",
    "original",
    "dialogue",
    "Companion",
    "undo",
    "zoom in",
    "Google Translate",
    "settings",
    "pause",
    "next page",
    "previous page",
];

/// Which language the user speaks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Spoken {
    /// Vietnamese or English, told apart by the sound.
    Either,
    /// The one with this code in [`models::MODELS`].
    Only(&'static str),
}

impl Spoken {
    /// `code` is what the user picked, if they did.
    pub fn parse(code: Option<&str>) -> Result<Spoken, String> {
        let Some(code) = code else {
            return Ok(Spoken::Either);
        };
        models::MODELS
            .iter()
            .flat_map(|model| model.languages)
            .find(|(own, _)| *own == code)
            .map(|(own, _)| Spoken::Only(own))
            .ok_or_else(|| format!("Speech in \"{code}\" is not recognized"))
    }

    fn codes(self) -> Vec<&'static str> {
        match self {
            Spoken::Either => vec!["vi", "en"],
            Spoken::Only(code) => vec![code],
        }
    }
}

/// The language of a recording whose sound is `vietnamese` rather than English, from 0 to 1.
fn choose(vietnamese: f32, expected: &str) -> &'static str {
    let needed = if expected == "en" { OTHER } else { 1.0 - OTHER };
    if vietnamese >= needed { "vi" } else { "en" }
}

struct Recognizer {
    code: &'static str,
    /// What the model calls the language.
    tag: &'static str,
    models: Models,
}

impl Recognizer {
    /// The words in `samples`, none once `late`.
    fn transcribe(&self, samples: &[f32], late: &dyn Fn() -> bool) -> Result<String, String> {
        let mut work = Transcription::new(&self.models, self.tag, DEFAULT_BEAM)?;
        let known = match self.code {
            "vi" => VIETNAMESE,
            "en" => ENGLISH,
            _ => &[],
        };
        work.set_context_phrases(known, DEFAULT_CONTEXT_SCORE);
        work.push(&[0.0; BEFORE]);
        work.push(samples);
        work.push(&[0.0; AFTER]);
        work.finish();
        let mut text = String::new();
        while !late() {
            let Some(words) = work.next() else { break };
            for word in words {
                if !word.join && !text.is_empty() {
                    text.push(' ');
                }
                text.push_str(&word.text);
            }
        }
        Ok(text)
    }
}

struct Loaded {
    spoken: Spoken,
    recognizers: Vec<Recognizer>,
    /// Tells the languages apart when there are two.
    teller: Option<lid::Model>,
}

impl Loaded {
    /// What tells the languages apart by the sound, or the only one there is.
    fn language(&self, samples: &[f32], expected: &str) -> &'static str {
        let Some(teller) = &self.teller else {
            return self.recognizers[0].code;
        };
        let speech = teller.speech(samples).filter(|speech| !speech.is_empty());
        let heard = teller.predict_parallel(speech.as_deref().unwrap_or(samples), lid::Mode::Fast);
        let heard = teller.restrict(&heard, &["vi", "en"]);
        let of = |code: &str| {
            let at = teller.languages().iter().position(|own| own == code);
            at.and_then(|at| heard.get(at).copied()).unwrap_or(0.0)
        };
        let (vietnamese, english) = (of("vi"), of("en"));
        // The rest is for languages that sound like neither.
        choose(
            vietnamese / (vietnamese + english).max(f32::MIN_POSITIVE),
            expected,
        )
    }

    fn transcribe(
        &self,
        samples: &[f32],
        expected: &str,
        late: &dyn Fn() -> bool,
    ) -> Result<String, String> {
        let code = self.language(samples, expected);
        let (first, others): (Vec<_>, Vec<_>) =
            self.recognizers.iter().partition(|one| one.code == code);
        // A model makes nothing of a short request in the other language.
        for one in first.into_iter().chain(others) {
            let text = one.transcribe(samples, late)?;
            if late() || text.chars().any(char::is_alphanumeric) {
                return Ok(text);
            }
        }
        Ok(String::new())
    }
}

pub(crate) struct Speech {
    /// What came with the app, and what was downloaded.
    dir: PathBuf,
    downloads: PathBuf,
    /// Open while the microphone is on, so that they need not load for every sentence.
    loaded: Mutex<Option<Arc<Loaded>>>,
    /// Counts the recordings. A newer one ends the work on those before.
    newest: AtomicU64,
    /// 2 MB, so it stays.
    detector: Mutex<Option<voice::Detector>>,
    /// Held during a download, one at a time.
    fetching: Mutex<()>,
    /// The file being downloaded, and how much of it is there.
    fetched: Mutex<Option<(&'static str, u64)>>,
}

impl Speech {
    pub fn new(dir: PathBuf, downloads: PathBuf) -> Speech {
        Speech {
            dir,
            downloads,
            loaded: Mutex::new(None),
            newest: AtomicU64::new(0),
            detector: Mutex::new(None),
            fetching: Mutex::new(()),
            fetched: Mutex::new(None),
        }
    }

    /// Whether the app came with its models.
    pub fn there(&self) -> bool {
        self.dir.join(DETECTOR).is_file()
            && self.dir.join(TELLER).is_file()
            && Spoken::Either
                .codes()
                .iter()
                .all(|code| models::find(code).is_some_and(|(model, _)| self.has(model)))
    }

    fn path(&self, name: &str) -> Option<PathBuf> {
        [&self.dir, &self.downloads]
            .map(|dir| dir.join(name))
            .into_iter()
            .find(|path| path.is_file())
    }

    fn has(&self, model: &Model) -> bool {
        self.path(model.file.name).is_some()
    }

    fn read(&self, name: &str) -> Result<Vec<u8>, String> {
        let path = self
            .path(name)
            .ok_or_else(|| format!("{name} is missing"))?;
        let mut bytes = Vec::new();
        File::open(path)
            .and_then(|file| GzDecoder::new(file).read_to_end(&mut bytes))
            .map_err(|e| format!("{name}: {e}"))?;
        Ok(bytes)
    }

    /// Every language there is a model for, whether it is on this computer, the size of its
    /// download in bytes, and how much of that is there while it is downloaded.
    pub fn languages(&self) -> Value {
        let fetched = *lock(&self.fetched);
        let list: Vec<Value> = models::MODELS
            .iter()
            .flat_map(|model| model.languages.iter().map(move |(code, _)| (model, code)))
            .map(|(model, code)| {
                let received = fetched
                    .filter(|(name, _)| *name == model.file.name)
                    .map(|(_, received)| received);
                json!({"code": code, "ready": self.has(model), "bytes": model.file.bytes, "received": received})
            })
            .collect();
        json!(list)
    }

    /// Downloads the model of a language that did not come with the app.
    pub fn fetch(&self, spoken: Spoken) -> Result<(), String> {
        let _one = lock(&self.fetching);
        for code in spoken.codes() {
            let (model, _) = models::find(code).ok_or("No such language")?;
            if self.has(model) {
                continue;
            }
            let file = &model.file;
            *lock(&self.fetched) = Some((file.name, 0));
            let result = files::ensure(&self.downloads, file, |received, _| {
                *lock(&self.fetched) = Some((file.name, received));
            });
            *lock(&self.fetched) = None;
            result?;
        }
        Ok(())
    }

    fn load(&self, spoken: Spoken) -> Result<Loaded, String> {
        let vad = self.read(DETECTOR)?;
        let recognizer = |code: &'static str| -> Result<Recognizer, String> {
            let (model, tag) = models::find(code).ok_or("No such language")?;
            let name = model.file.name;
            let asr = self.read(name)?;
            let mut models = Models::load(Files {
                asr: &asr,
                vad: &vad,
            })
            .map_err(|e| format!("{name}: {e}"))?;
            models.set_threads(cpu_threads());
            Ok(Recognizer { code, tag, models })
        };
        let codes = spoken.codes();
        let teller = if codes.len() > 1 {
            let error = |e: &str| format!("{TELLER}: {e}");
            let mut teller = lid::Model::from_bytes(&self.read(TELLER)?).map_err(error)?;
            teller.set_vad(&vad).map_err(error)?;
            teller.set_threads(cpu_threads());
            Some(teller)
        } else {
            None
        };
        let recognizers = thread::scope(|scope| {
            let work: Vec<_> = codes
                .iter()
                .map(|code| scope.spawn(|| recognizer(code)))
                .collect();
            work.into_iter()
                .map(|one| one.join().map_err(|_| "Loading the speech model failed")?)
                .collect::<Result<Vec<_>, String>>()
        })?;
        Ok(Loaded {
            spoken,
            recognizers,
            teller,
        })
    }

    /// Loads the models before the user speaks.
    pub fn open(&self, spoken: Spoken) -> Result<(), String> {
        self.opened(spoken).map(|_| ())
    }

    fn opened(&self, spoken: Spoken) -> Result<Arc<Loaded>, String> {
        let mut slot = lock(&self.loaded);
        if let Some(loaded) = slot.as_ref().filter(|loaded| loaded.spoken == spoken) {
            return Ok(Arc::clone(loaded));
        }
        // Not both at once.
        *slot = None;
        let loaded = Arc::new(self.load(spoken)?);
        *slot = Some(Arc::clone(&loaded));
        Ok(loaded)
    }

    /// Frees the models.
    pub fn close(&self) {
        self.newest.fetch_add(1, SeqCst);
        *lock(&self.loaded) = None;
        if let Some(detector) = lock(&self.detector).as_mut() {
            detector.forget();
        }
    }

    /// Whether anyone spoke in these samples so far, and for how long they have been quiet.
    pub fn heard(&self, samples: &[f32]) -> Result<voice::Heard, String> {
        let mut slot = lock(&self.detector);
        if slot.is_none() {
            let model = Vad::from_onnx(&self.read(DETECTOR)?).map_err(String::from)?;
            *slot = Some(voice::Detector::new(model));
        }
        Ok(slot.as_mut().expect("opened above").hear(samples))
    }

    /// Text of mono samples at [`RATE`]; none when nobody spoke, or when a newer recording came
    /// meanwhile. `expected` is the likelier of two languages. The models stay open for the next
    /// recording.
    pub fn listen(
        &self,
        samples: &[f32],
        spoken: Spoken,
        expected: &str,
    ) -> Result<Option<String>, String> {
        let turn = self.newest.fetch_add(1, SeqCst) + 1;
        let late = || self.newest.load(SeqCst) != turn;
        let samples = &samples[..samples.len().min(MAX_SAMPLES)];
        let heard = self.heard(samples)?;
        if !heard.speech {
            return Ok(None);
        }
        let samples = &samples[heard.part];
        let loaded = self.opened(spoken)?;
        if late() {
            return Ok(None);
        }
        let text = loaded.transcribe(samples, expected, &late)?;
        Ok(Some(text).filter(|text| !late() && !text.is_empty()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::HashSet, fs};

    #[test]
    fn the_models_are_there_only_when_all_files_are() {
        let dir = std::env::temp_dir().join(format!("lilyzono-speech-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let speech = Speech::new(dir.clone(), dir.join("downloads"));
        for name in ["vi.tzf.gz", "en-ru-uk.tzf.gz", TELLER, DETECTOR] {
            assert!(!speech.there(), "{name}");
            fs::write(dir.join(name), b"").unwrap();
        }
        assert!(speech.there());
        // A language is ready with its model, wherever that is.
        let ready = |code: &str| {
            let list = speech.languages();
            let one = list.as_array().unwrap().iter().find(|l| l["code"] == code);
            one.unwrap()["ready"] == true
        };
        assert!(ready("vi") && ready("en") && ready("uk") && !ready("ja"));
        fs::create_dir_all(dir.join("downloads")).unwrap();
        fs::write(dir.join("downloads/ja.tzf.gz"), b"").unwrap();
        assert!(ready("ja") && !ready("ko"));
        fs::remove_dir_all(dir).unwrap();
        assert!(!Speech::new("/nonexistent".into(), "/nonexistent".into()).there());
    }

    #[test]
    fn the_app_comes_with_the_models_this_code_opens() {
        let pins: Value =
            serde_json::from_str(include_str!("../../../desktop/speech/files.json")).unwrap();
        for code in Spoken::Either.codes() {
            let (model, _) = models::find(code).unwrap();
            let pin = &pins[model.file.name];
            assert_eq!(pin["url"], model.file.url);
            assert_eq!(pin["sha256"], model.file.sha256);
        }
        assert!(pins[TELLER].is_object() && pins[DETECTOR].is_object());
        assert_eq!(pins.as_object().unwrap().len(), 4);
    }

    #[test]
    fn the_other_language_has_to_sound_clearly_like_it() {
        for expected in ["vi", "en"] {
            assert_eq!(choose(0.95, expected), "vi");
            assert_eq!(choose(0.05, expected), "en");
        }
        assert_eq!(choose(0.3, "vi"), "vi");
        assert_eq!(choose(0.7, "en"), "en");
    }

    #[test]
    fn every_language_is_there_once_and_can_be_picked() {
        let codes: Vec<&str> = models::MODELS
            .iter()
            .flat_map(|model| model.languages)
            .map(|(code, _)| *code)
            .collect();
        assert_eq!(codes.iter().collect::<HashSet<_>>().len(), codes.len());
        for code in codes {
            assert_eq!(Spoken::parse(Some(code)), Ok(Spoken::Only(code)));
            assert!(models::find(code).is_some());
        }
        assert_eq!(Spoken::parse(None), Ok(Spoken::Either));
        assert!(Spoken::parse(Some("tlh")).is_err());
        for model in &models::MODELS {
            assert_eq!(model.file.sha256.len(), 64, "{}", model.file.name);
        }
    }

    /// Needs the folder with the models that ship: LILYZONO_TEST_SPEECH.
    #[test]
    fn noise_and_silence_are_not_speech() {
        let Some(dir) = std::env::var_os("LILYZONO_TEST_SPEECH") else {
            return;
        };
        let speech = Speech::new(dir.into(), "/nonexistent".into());
        let mut seed = 1u32;
        let noise: Vec<f32> = (0..3 * RATE)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed as f32 / u32::MAX as f32 - 0.5) * 0.1
            })
            .collect();
        let hum: Vec<f32> = (0..3 * RATE)
            .map(|i| (i as f32 * 50.0 * std::f32::consts::TAU / RATE as f32).sin() * 0.1)
            .collect();
        for sound in [vec![0.0; 3 * RATE], noise, hum] {
            let heard = speech.heard(&sound).unwrap();
            assert!(!heard.speech);
            assert_eq!(speech.listen(&sound, Spoken::Either, "vi"), Ok(None));
        }
    }
}
