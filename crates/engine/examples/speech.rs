//! Tries the speech recognition models outside the app.
//!
//! cargo run --release --example speech -- <onnxruntime.dll> <models dir> <recording.wav>...
//!
//! Recordings are 16-bit mono WAV files at 16 kHz with a plain 44-byte header.
//! The models are used from, and downloaded to, `<models dir>/speech`. HighRes
//! must be in `<models dir>`: the engine tries the graphics card with it.
//!
//! Each recording is recognized as a whole and then the way LilyDive does it,
//! after drafts of its beginning. The text has to be the same.

use lilyzono_engine::{Engine, Phase, Request, bytes_of};
use std::{fs, sync::Arc, thread, time::Duration, time::Instant};

const RATE: usize = 16_000;

fn send(engine: &Arc<Engine>, method: &str, path: &str, query: &str, body: Vec<u8>) -> Vec<u8> {
    let started = Instant::now();
    let response = engine.handle(Request {
        method: method.into(),
        path: path.into(),
        query: query.into(),
        origin: None,
        body,
    });
    let error = String::from_utf8_lossy(&response.body[..response.body.len().min(400)]);
    assert_eq!(response.status, 200, "{path}: {error}");
    if path != "/speech" {
        println!("{path}: {:.2} s", started.elapsed().as_secs_f64());
    }
    response.body
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let engine = Engine::new(args[0].clone().into(), args[1].clone().into());
    engine.prepare();
    while !matches!(engine.phase(), Phase::Ready | Phase::Failed(_)) {
        thread::sleep(Duration::from_millis(100));
    }
    send(&engine, "POST", "/speech/install", "", vec![]);
    loop {
        let status: serde_json::Value =
            serde_json::from_slice(&send(&engine, "GET", "/speech", "", vec![])).unwrap();
        if status["state"] != "downloading" {
            println!("{status}");
            break;
        }
        thread::sleep(Duration::from_millis(500));
    }
    for path in &args[2..] {
        let file = fs::read(path).unwrap();
        let samples: Vec<f32> = file[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0)
            .collect();
        send(&engine, "POST", "/speech/listen/open", "", vec![]);
        let heard = send(&engine, "POST", "/speech/heard", "", bytes_of(&samples));
        println!("{}", String::from_utf8_lossy(&heard));
        let answer = send(&engine, "POST", "/speech/listen", "", bytes_of(&samples));
        println!("{path}: {}", String::from_utf8_lossy(&answer));
        for seconds in 1..samples.len().div_ceil(RATE) {
            let draft = bytes_of(&samples[..seconds * RATE]);
            send(&engine, "POST", "/speech/draft", "", draft);
        }
        println!("after drafts:");
        let again = send(&engine, "POST", "/speech/listen", "", bytes_of(&samples));
        if again != answer {
            println!("DIFFERENT: {}", String::from_utf8_lossy(&again));
        }
    }
}
