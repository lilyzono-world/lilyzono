use ort::{
    environment::Environment,
    session::{
        Session,
        builder::{GraphOptimizationLevel, SessionBuilder},
    },
};
use std::{path::Path, sync::Mutex};

static ENVIRONMENT: Mutex<Option<Environment>> = Mutex::new(None);

pub fn environment(runtime: &Path) -> Result<Environment, Box<dyn std::error::Error>> {
    let mut state = ENVIRONMENT
        .lock()
        .map_err(|_| "ONNX environment lock was poisoned")?;
    if let Some(env) = &*state {
        return Ok(env.clone());
    }
    let env = ort::init_from(runtime)?.build()?;
    *state = Some(env.clone());
    Ok(env)
}

fn builder(env: &Environment, threads: usize) -> Result<SessionBuilder, ort::Error> {
    let mut builder = Session::builder(env)
        .map_err(ort::Error::<()>::from)?
        .with_optimization_level(GraphOptimizationLevel::Level1)
        .map_err(ort::Error::<()>::from)?;
    if threads > 0 {
        builder = builder
            .with_intra_threads(threads)
            .map_err(ort::Error::<()>::from)?
            .with_inter_threads(1)
            .map_err(ort::Error::<()>::from)?;
    }
    Ok(builder)
}

pub fn directml_session(
    env: &Environment,
    path: &Path,
    threads: usize,
) -> Result<Session, ort::Error> {
    builder(env, threads)?
        .with_memory_pattern(false)
        .and_then(|builder| {
            builder.with_execution_providers([ort::ep::DirectML::default()
                .with_device_id(0)
                .build()
                .error_on_failure()])
        })
        .map_err(ort::Error::<()>::from)?
        .commit_from_file(path)
}

pub fn session(
    env: &Environment,
    path: &Path,
    threads: usize,
    gpu: bool,
) -> Result<Session, ort::Error> {
    if cfg!(windows)
        && gpu
        && let Ok(model) = directml_session(env, path, threads)
    {
        return Ok(model);
    }
    builder(env, threads)?.commit_from_file(path)
}

pub fn resample_axis(source: usize, target: usize) -> Vec<(usize, usize, f64)> {
    let scale = source as f64 / target as f64;
    (0..target)
        .map(|index| {
            let position = ((index as f64 + 0.5) * scale - 0.5).clamp(0.0, (source - 1) as f64);
            let low = position.floor() as usize;
            (low, (low + 1).min(source - 1), position - low as f64)
        })
        .collect()
}
