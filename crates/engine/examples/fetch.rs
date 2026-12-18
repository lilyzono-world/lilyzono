//! Runs the app's downloads outside the app, to check them on a machine.
//!
//! cargo run --release --example fetch -- models <dir>
//! cargo run --release --example fetch -- cuda <dir>

use lilyzono_engine::{cuda_pack, files};
use std::{path::Path, time::Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (Some(what), Some(dir)) = (args.first(), args.get(1)) else {
        eprintln!("usage: fetch models|cuda <dir>");
        std::process::exit(2);
    };
    let dir = Path::new(dir);
    let started = Instant::now();
    let mut shown = 0u64;
    let mut report = |done: u64, total: u64| {
        if done >= shown + (100 << 20) || done == total {
            shown = done;
            println!("{} / {} MB", done >> 20, total >> 20);
        }
    };
    let result = match what.as_str() {
        "models" => [files::HIGHRES, files::LAMA]
            .iter()
            .try_for_each(|file| files::ensure(dir, file, &mut report).map(drop)),
        "cuda" => cuda_pack::install_from_pypi(dir, report),
        _ => Err("expected models or cuda".into()),
    };
    match result {
        Ok(()) => println!("done in {:.0} s", started.elapsed().as_secs_f64()),
        Err(error) => {
            eprintln!("failed: {error}");
            std::process::exit(1);
        }
    }
    if what == "cuda" {
        println!("installed: {}", cuda_pack::installed(dir));
    }
}
