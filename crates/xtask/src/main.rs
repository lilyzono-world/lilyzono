//! Developer tasks: `cargo run --locked -p xtask -- <wasm-budget | lang-report | studio-pack>`.

mod studio_pack;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

/// Built files and the size each may reach. Raise a limit in the change that needs it, and say
/// why there. The page core was 2,710,796 bytes when it first got a limit; redrawing speed lines
/// and following the strokes of letters brought it to 3.1 MB, and building the page pipeline for
/// speed to 3.3 MB. Reading requests to LilyDive took 73 KB, and zip 9
/// in place of zip 4 another 48 KB.
const WASM_LIMITS: [(&str, u64); 1] = [("dist/site/assets/koharu-page.wasm", 3_700_000)];

fn main() -> ExitCode {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let task = std::env::args().nth(1);
    let result = match task.as_deref() {
        Some("wasm-budget") => wasm_budget(&root),
        Some("lang-report") => lang_report(&root),
        Some("studio-pack") => studio_pack::run(&root, &root.join("target/release/studio.pack")),
        _ => Err(
            "usage: cargo run --locked -p xtask -- <wasm-budget | lang-report | studio-pack>"
                .to_string(),
        ),
    };
    match result {
        Ok(text) => {
            println!("{text}");
            ExitCode::SUCCESS
        }
        Err(text) => {
            eprintln!("{text}");
            ExitCode::FAILURE
        }
    }
}

fn wasm_budget(root: &Path) -> Result<String, String> {
    let checks: Vec<_> = WASM_LIMITS
        .iter()
        .map(|&(path, limit)| {
            let size = std::fs::metadata(root.join(path)).ok().map(|m| m.len());
            check_size(path, size, limit)
        })
        .collect();
    let text = checks
        .iter()
        .map(|check| check.as_ref().unwrap_or_else(|failure| failure).as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if checks.iter().all(Result::is_ok) {
        Ok(text)
    } else {
        Err(text)
    }
}

fn check_size(path: &str, size: Option<u64>, limit: u64) -> Result<String, String> {
    match size {
        None => Err(format!("{path}: not built, run npm run build:editor")),
        Some(size) if size > limit => Err(format!(
            "{path}: {size} bytes, {} over the limit of {limit}",
            size - limit
        )),
        Some(size) => Ok(format!("{path}: {size} of {limit} bytes")),
    }
}

/// Lines in tracked Rust and TypeScript files. Tests written in TypeScript (`.cts`) are separate.
fn lang_report(root: &Path) -> Result<String, String> {
    let listed = Command::new("git")
        .current_dir(root)
        .args(["ls-files", "-z", "*.rs", "*.ts", "*.cts"])
        .output()
        .map_err(|error| format!("git ls-files: {error}"))?;
    if !listed.status.success() {
        return Err(String::from_utf8_lossy(&listed.stderr).into_owned());
    }
    let paths = String::from_utf8(listed.stdout).map_err(|error| error.to_string())?;
    let mut files = Vec::new();
    for path in paths.split('\0').filter(|path| !path.is_empty()) {
        let full: PathBuf = root.join(path);
        let text = std::fs::read_to_string(&full).map_err(|error| format!("{path}: {error}"))?;
        files.push((path.to_string(), text.lines().count()));
    }
    Ok(format_report(&files))
}

fn format_report(files: &[(String, usize)]) -> String {
    let mut totals: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    for (path, lines) in files {
        let extension = path.rsplit('.').next().unwrap_or_default();
        let total = totals.entry(extension).or_default();
        total.0 += 1;
        total.1 += lines;
    }
    let all: usize = totals.values().map(|total| total.1).sum();
    totals
        .iter()
        .map(|(extension, (count, lines))| {
            let share = *lines as f64 * 100.0 / all.max(1) as f64;
            format!(".{extension:<4}{count:>5} files{lines:>9} lines{share:>6.1}%")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_passes_up_to_its_limit_and_must_exist() {
        assert!(check_size("a.wasm", Some(100), 100).is_ok());
        assert!(check_size("a.wasm", Some(101), 100).is_err());
        assert!(check_size("a.wasm", None, 100).is_err());
    }

    #[test]
    fn lines_are_added_up_by_extension() {
        let files = [
            ("a/b.rs", 30),
            ("c.test.cts", 10),
            ("d.ts", 40),
            ("e.rs", 20),
        ]
        .map(|(path, lines)| (path.to_string(), lines));
        let report = format_report(&files);
        assert!(
            report.contains(".rs      2 files       50 lines  50.0%"),
            "{report}"
        );
        assert!(
            report.contains(".ts      1 files       40 lines  40.0%"),
            "{report}"
        );
    }
}
