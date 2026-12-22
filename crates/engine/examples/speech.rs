//! Tries the speech models outside the app.
//!
//! cargo run --release --example speech -- <onnxruntime.dll> <models dir> <recording.wav>...
//! cargo run --release --example speech -- <onnxruntime.dll> <models dir> say vi "Xong rồi." out.wav
//!
//! Recordings are 16-bit mono WAV files at 16 kHz with a plain 44-byte header.
//! The models are used from, and downloaded to, `<models dir>/speech`. HighRes
//! must be in `<models dir>`: the engine tries the graphics card with it.

use lilyzono_engine::{Engine, Phase, Request, bytes_of, f32s};
use std::{fs, sync::Arc, thread, time::Duration, time::Instant};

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
    let say = args[2] == "say";
    let part = if say { "say" } else { "listen" };
    send(
        &engine,
        "POST",
        &format!("/speech/{part}/install"),
        "",
        vec![],
    );
    loop {
        let status: serde_json::Value =
            serde_json::from_slice(&send(&engine, "GET", "/speech", "", vec![])).unwrap();
        if status[part]["state"] != "downloading" {
            println!("{status}");
            break;
        }
        thread::sleep(Duration::from_millis(500));
    }
    if say {
        let query = format!("lang={}", args[3]);
        let sound = f32s(&send(
            &engine,
            "POST",
            "/speech/say",
            &query,
            args[4].clone().into(),
        ))
        .unwrap();
        println!("{:.1} s of sound", sound.len() as f64 / 46_305.0);
        fs::write(&args[5], wav(&sound)).unwrap();
        return;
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
    }
}

fn wav(sound: &[f32]) -> Vec<u8> {
    let bytes = sound.len() as u32 * 2;
    let mut out = b"RIFF".to_vec();
    out.extend((36 + bytes).to_le_bytes());
    out.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    out.extend(46_305u32.to_le_bytes());
    out.extend(92_610u32.to_le_bytes());
    out.extend(b"\x02\0\x10\0data");
    out.extend(bytes.to_le_bytes());
    for value in sound {
        out.extend(((value.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}
