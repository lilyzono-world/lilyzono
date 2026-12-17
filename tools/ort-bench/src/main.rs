//! Times the HighRes layout and LaMa models with native ONNX Runtime.
//!
//! ort-bench <highres.onnx> <lama.onnx> <page image> [cpu|directml|cuda] [runs]
//!
//! Prints session creation, first and warm run times as JSON lines.

use std::{env, error::Error, time::Instant};

#[cfg(any(feature = "directml", feature = "cuda"))]
use ort::ep;
use ort::{
    environment::Environment,
    session::{Session, builder::GraphOptimizationLevel},
    value::Tensor,
};

const SIDE: usize = 1920;

fn session(env: &Environment, path: &str, provider: &str) -> Result<(Session, f64), Box<dyn Error>> {
    let started = Instant::now();
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    let mut builder = Session::builder(env)?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?
        .with_intra_threads(threads)
        .map_err(|e| e.to_string())?;
    builder = match provider {
        #[cfg(feature = "directml")]
        "directml" => builder
            .with_execution_providers([ep::DirectML::default()
                .with_performance_preference(ep::directml::PerformancePreference::HighPerformance)
                .build()
                .error_on_failure()])
            .map_err(|e| e.to_string())?,
        #[cfg(feature = "cuda")]
        "cuda" => builder
            .with_execution_providers([ep::CUDA::default().build().error_on_failure()])
            .map_err(|e| e.to_string())?,
        "cpu" => builder,
        other => return Err(format!("provider {other} is not built in").into()),
    };
    let session = builder.commit_from_file(path)?;
    Ok((session, started.elapsed().as_secs_f64() * 1000.0))
}

/// White letterbox on the right and bottom, ImageNet normalisation, as the web worker does.
fn highres_input(page: &image::RgbImage) -> Vec<f32> {
    let scale = SIDE as f64 / page.width().max(page.height()) as f64;
    let (w, h) = (
        ((page.width() as f64 * scale).round() as u32).max(1),
        ((page.height() as f64 * scale).round() as u32).max(1),
    );
    let resized = image::imageops::resize(page, w, h, image::imageops::FilterType::Triangle);
    let mean = [0.485f32, 0.456, 0.406];
    let std = [0.229f32, 0.224, 0.225];
    let area = SIDE * SIDE;
    let mut data = vec![0.0f32; area * 3];
    for c in 0..3 {
        data[c * area..(c + 1) * area].fill((1.0 - mean[c]) / std[c]);
    }
    for (x, y, pixel) in resized.enumerate_pixels() {
        let index = y as usize * SIDE + x as usize;
        for c in 0..3 {
            data[c * area + index] = (pixel[c] as f32 / 255.0 - mean[c]) / std[c];
        }
    }
    data
}

fn time<F: FnMut() -> Result<(), Box<dyn Error>>>(runs: usize, mut f: F) -> Result<(f64, f64), Box<dyn Error>> {
    let started = Instant::now();
    f()?;
    let first = started.elapsed().as_secs_f64() * 1000.0;
    let mut warm = Vec::new();
    for _ in 0..runs {
        let started = Instant::now();
        f()?;
        warm.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    warm.sort_by(f64::total_cmp);
    Ok((first, warm.get(warm.len() / 2).copied().unwrap_or(first)))
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = env::args().collect();
    if args.len() < 4 {
        return Err("usage: ort-bench <highres.onnx> <lama.onnx> <page> [cpu|directml|cuda] [runs]".into());
    }
    let provider = args.get(4).map_or("cpu", String::as_str);
    let runs = args.get(5).and_then(|n| n.parse().ok()).unwrap_or(3);
    let page = image::open(&args[3])?.to_rgb8();

    let env = ort::init().with_name("ort-bench").build()?;
    let (mut highres, load) = session(&env, &args[1], provider)?;
    let input = highres_input(&page);
    let (first, warm) = time(runs, || {
        let tensor = Tensor::from_array(([1usize, 3, SIDE, SIDE], input.clone()))?;
        let outputs = highres.run(ort::inputs!["input" => tensor])?;
        let (_, labels) = outputs["labels"].try_extract_tensor::<f32>()?;
        if labels.len() != 1500 {
            return Err("unexpected HighRes output".into());
        }
        Ok(())
    })?;
    println!("{{\"model\":\"highres\",\"provider\":\"{provider}\",\"loadMs\":{load:.0},\"firstMs\":{first:.0},\"warmMs\":{warm:.0}}}");
    drop(highres);

    let (mut lama, load) = session(&env, &args[2], provider)?;
    let side = 512usize;
    let crop = image::imageops::resize(&page, side as u32, side as u32, image::imageops::FilterType::Triangle);
    let mut rgb = vec![0.0f32; 3 * side * side];
    let mut mask = vec![0.0f32; side * side];
    for (x, y, pixel) in crop.enumerate_pixels() {
        let index = y as usize * side + x as usize;
        for c in 0..3 {
            rgb[c * side * side + index] = pixel[c] as f32 / 255.0;
        }
        if (160..352).contains(&x) && (200..300).contains(&y) {
            mask[index] = 1.0;
        }
    }
    let (first, warm) = time(runs, || {
        let image = Tensor::from_array(([1usize, 3, side, side], rgb.clone()))?;
        let hole = Tensor::from_array(([1usize, 1, side, side], mask.clone()))?;
        let outputs = lama.run(ort::inputs!["image" => image, "mask" => hole])?;
        let (_, output) = outputs["output"].try_extract_tensor::<f32>()?;
        if output.len() != 3 * side * side {
            return Err("unexpected LaMa output".into());
        }
        Ok(())
    })?;
    println!("{{\"model\":\"lama-512\",\"provider\":\"{provider}\",\"loadMs\":{load:.0},\"firstMs\":{first:.0},\"warmMs\":{warm:.0}}}");
    Ok(())
}
