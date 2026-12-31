//! Tries the speech recognition models outside the app.
//!
//! cargo run --release --example speech -- <onnxruntime.dll> <vi|en|only=ja> <recording.wav>...
//!
//! Recordings are 16-bit mono WAV files at 16 kHz with a plain 44-byte header. The models are
//! in the folder `speech` next to onnxruntime.dll, where `tools/build_desktop.ts` puts them.
//! That of another language is downloaded into the folder in LILYZONO_MODELS.

use lilyzono_engine::{Engine, Request, bytes_of};
use std::{fs, sync::Arc, time::Instant};

const RATE: usize = 16_000;

fn send(engine: &Arc<Engine>, path: &str, language: &str, body: Vec<u8>) -> String {
    let response = engine.handle(Request {
        method: "POST".into(),
        path: path.into(),
        query: match language.starts_with("only=") {
            true => format!("language=en&{language}"),
            false => format!("language={language}"),
        },
        origin: None,
        body,
    });
    let answer = String::from_utf8_lossy(&response.body).into_owned();
    assert_eq!(response.status, 200, "{path}: {answer}");
    answer
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [runtime, language, recordings @ ..] = &args[..] else {
        panic!("expected onnxruntime.dll, a language and recordings");
    };
    let engine = Engine::new(
        runtime.into(),
        std::env::var_os("LILYZONO_MODELS")
            .unwrap_or("nonexistent".into())
            .into(),
    );
    send(&engine, "/speech/fetch", language, vec![]);
    let started = Instant::now();
    send(&engine, "/speech/open", language, vec![]);
    println!("open: {:.0} ms", started.elapsed().as_secs_f64() * 1e3);
    for path in recordings {
        let file = fs::read(path).unwrap();
        let samples: Vec<f32> = file[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0)
            .collect();
        let started = Instant::now();
        let answer = send(&engine, "/speech/listen", language, bytes_of(&samples));
        let took = started.elapsed().as_secs_f64() * 1e3;
        let seconds = samples.len() as f64 / RATE as f64;
        println!("{path}: {took:.0} ms for {seconds:.1} s: {answer}");
    }
}
