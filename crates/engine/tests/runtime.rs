//! Runs the engine against a real ONNX Runtime library with stand-in graphs
//! that have the same inputs and outputs as HighRes and LaMa Manga.
//! Set LILYZONO_TEST_ORT to an onnxruntime shared library (1.24 or newer);
//! without it the test only checks that the fixtures exist.

use lilyzono_engine::{
    Device, Engine, HIGHRES_MASK_SIDE, HIGHRES_SIDE, Request, bytes_of, f32s, files::Pinned,
};
use std::{fs, path::PathBuf};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn pinned(name: &'static str) -> Pinned {
    Pinned {
        name,
        url: "not-a-url",
        sha256: "",
        bytes: 0,
    }
}

#[test]
fn stand_in_models_run_on_the_cpu() {
    let models = std::env::temp_dir().join(format!("lilyzono-engine-rt-{}", std::process::id()));
    fs::create_dir_all(&models).unwrap();
    for name in ["highres-standin.onnx", "lama-standin.onnx"] {
        fs::copy(fixture(name), models.join(name)).unwrap();
    }
    let Some(runtime) = std::env::var_os("LILYZONO_TEST_ORT") else {
        eprintln!("LILYZONO_TEST_ORT is not set; skipping the runtime test");
        return;
    };
    let engine = Engine::with_models(
        PathBuf::from(runtime),
        models.clone(),
        pinned("highres-standin.onnx"),
        pinned("lama-standin.onnx"),
    );

    // LaMa on a window that is not 512 x 512.
    let (w, h) = (384, 256);
    let mut input = vec![0.25f32; w * h * 3];
    input.extend((0..w * h).map(|i| if i % 2 == 0 { 1.0 } else { 0.0 }));
    let (output, provider) = engine.lama(&input, w, h, Device::Cpu).unwrap();
    assert_eq!(provider, "cpu");
    assert_eq!(output.len(), w * h * 3);
    assert_eq!((output[0], output[1]), (0.5, 0.25));

    // HighRes through the request interface, then two masks by query.
    let side = HIGHRES_SIDE * HIGHRES_SIDE;
    let mut tensor = vec![1.0f32; 3 * side];
    tensor[0] = 7.0;
    let origin = Some("https://lilyzono.pages.dev".to_string());
    let response = engine.handle(Request {
        method: "POST".into(),
        path: "/highres".into(),
        query: "device=cpu".into(),
        origin: origin.clone(),
        body: bytes_of(&tensor),
    });
    assert_eq!(
        response.status,
        200,
        "{}",
        String::from_utf8_lossy(&response.body)
    );
    let head = f32s(&response.body).unwrap();
    assert_eq!(head.len(), 1500 + 1200);
    let id = response
        .headers
        .iter()
        .find(|(k, _)| *k == "X-Engine-Id")
        .map(|(_, v)| v.clone())
        .unwrap();
    let response = engine.handle(Request {
        method: "POST".into(),
        path: "/highres/masks".into(),
        query: format!("id={id}"),
        origin: origin.clone(),
        body: [3u32, 299].iter().flat_map(|q| q.to_le_bytes()).collect(),
    });
    assert_eq!(response.status, 200);
    let masks = f32s(&response.body).unwrap();
    let mask_side = HIGHRES_MASK_SIDE * HIGHRES_MASK_SIDE;
    assert_eq!(masks.len(), 2 * mask_side);
    assert_eq!((masks[0], masks[1], masks[mask_side]), (7.0, 1.0, 7.0));

    // The same model from the page's RGB bytes: a white page normalizes to
    // ImageNet white in every channel, padding included.
    let (w, h) = (100, 150);
    let response = engine.handle(Request {
        method: "POST".into(),
        path: "/highres/page".into(),
        query: format!("width={w}&height={h}&device=cpu"),
        origin: origin.clone(),
        body: vec![255u8; w * h * 3],
    });
    assert_eq!(
        response.status,
        200,
        "{}",
        String::from_utf8_lossy(&response.body)
    );
    let id = response
        .headers
        .iter()
        .find(|(k, _)| *k == "X-Engine-Id")
        .map(|(_, v)| v.clone())
        .unwrap();
    let response = engine.handle(Request {
        method: "POST".into(),
        path: "/highres/masks".into(),
        query: format!("id={id}"),
        origin: origin.clone(),
        body: 0u32.to_le_bytes().to_vec(),
    });
    let white = ((1.0 - 0.485) / 0.229) as f32;
    assert!((f32s(&response.body).unwrap()[0] - white).abs() < 1e-6);

    // The finished layout of the same page: a text count, a balloon count,
    // and one record per text and balloon after them.
    let response = engine.handle(Request {
        method: "POST".into(),
        path: "/highres/layout".into(),
        query: format!("width={w}&height={h}&device=cpu&rtl=1"),
        origin: Some("https://lilyzono.pages.dev".to_string()),
        body: vec![255u8; w * h * 3],
    });
    assert_eq!(
        response.status,
        200,
        "{}",
        String::from_utf8_lossy(&response.body)
    );
    let number = |i: usize| f64::from_le_bytes(response.body[i * 8..i * 8 + 8].try_into().unwrap());
    let (texts, balloons) = (number(0) as usize, number(1) as usize);
    assert!(response.body.len() >= (2 + 4 * balloons + 22 * texts) * 8);
    fs::remove_dir_all(models).unwrap();
}
