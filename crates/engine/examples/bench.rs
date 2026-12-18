//! Times the engine on real pages, outside the app.
//!
//! cargo run --release --example bench -- <onnxruntime.dll> <models dir> <pages dir> [gpu|cpu] [limit]
//!
//! When the first argument is a folder instead, it is used as the app's
//! packs folder (with cuda/ and openvino/ inside) and the engine picks the
//! runtime the way the app does.
//!
//! The models directory must hold koharu-layout-highres.onnx and
//! lama-manga.onnx (the pinned files). Each page runs HighRes from its RGB
//! bytes, then LaMa on three 512 x 512 windows, and prints the provider and
//! times in milliseconds.

use lilyzono_engine::{Device, Engine};
use std::{path::PathBuf, time::Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 3 {
        eprintln!("usage: bench <onnxruntime library> <models dir> <pages dir> [gpu|cpu] [limit]");
        std::process::exit(2);
    }
    let device = if args.get(3).map(String::as_str) == Some("cpu") {
        Device::Cpu
    } else {
        Device::Gpu
    };
    let limit: usize = args.get(4).and_then(|v| v.parse().ok()).unwrap_or(10);
    let runtime = PathBuf::from(&args[0]);
    let engine = if runtime.is_dir() {
        Engine::with_packs(runtime.join("none.dll"), PathBuf::from(&args[1]), runtime)
    } else {
        Engine::new(runtime, PathBuf::from(&args[1]))
    };
    println!("runtime: {}", engine.runtime().display());
    let mut pages: Vec<PathBuf> = std::fs::read_dir(&args[2])
        .expect("pages dir")
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            matches!(
                p.extension().and_then(|e| e.to_str()),
                Some("png" | "jpg" | "jpeg" | "webp")
            )
        })
        .collect();
    pages.sort();
    pages.truncate(limit);
    println!("page,width,height,highres_ms,highres_provider,lama_ms_each,lama_provider");
    for page in pages {
        let image = image::open(&page).expect("decode page").to_rgb8();
        let (width, height) = (image.width() as usize, image.height() as usize);
        let rgb = image.into_raw();
        let started = Instant::now();
        let (_, head, highres_provider) = engine
            .highres_page(&rgb, width, height, device)
            .unwrap_or_else(|e| panic!("HighRes failed: {e}"));
        let highres_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(head.len(), 2700);
        // BENCH_DUMP=<dir> saves the 1500 label logits and 1200 box values of
        // each page as little-endian f32, to compare runtimes.
        if let Some(dir) = std::env::var_os("BENCH_DUMP") {
            let name = format!("{}.head.f32", page.file_name().unwrap().to_string_lossy());
            std::fs::write(
                PathBuf::from(dir).join(name),
                lilyzono_engine::bytes_of(&head),
            )
            .expect("write dump");
        }
        let side = 512.min(width).min(height);
        let area = side * side;
        let mut input = vec![0.0f32; area * 4];
        for y in 0..side {
            for x in 0..side {
                for c in 0..3 {
                    input[c * area + y * side + x] = rgb[(y * width + x) * 3 + c] as f32 / 255.0;
                }
                let hole =
                    (side / 4..side * 3 / 4).contains(&x) && (side / 3..side / 2).contains(&y);
                input[3 * area + y * side + x] = if hole { 1.0 } else { 0.0 };
            }
        }
        let mut lama_provider = "";
        let started = Instant::now();
        for _ in 0..3 {
            let (out, provider) = engine
                .lama(&input, side, side, device)
                .unwrap_or_else(|e| panic!("LaMa failed: {e}"));
            assert_eq!(out.len(), area * 3);
            lama_provider = provider;
        }
        let lama_ms = started.elapsed().as_secs_f64() * 1000.0 / 3.0;
        println!(
            "{},{width},{height},{highres_ms:.0},{highres_provider},{lama_ms:.0},{lama_provider}",
            page.file_name().unwrap().to_string_lossy()
        );
    }
}
