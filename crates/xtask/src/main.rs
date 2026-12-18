use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

/// Default byte budget for `dist/site/assets/koharu-page.wasm`:
/// `ceil(2_816_095 * 1.15)` measured after Unicode table deduplication.
const DEFAULT_KOHARU_MAX_BYTES: u64 = 3_238_510;

/// Default byte budget for `dist/site/assets/reader-core.wasm`:
/// `ceil(383_118 * 1.15)` measured at baseline.
const DEFAULT_READER_MAX_BYTES: u64 = 440_586;

const KOHARU_WASM_REL: &str = "dist/site/assets/koharu-page.wasm";
const READER_WASM_REL: &str = "dist/site/assets/reader-core.wasm";

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
struct ExtStats {
    files: usize,
    bytes: u64,
}

#[derive(Debug, PartialEq, Eq)]
struct BudgetConfig {
    koharu_max: u64,
    reader_max: u64,
}

impl Default for BudgetConfig {
    fn default() -> Self {
        Self {
            koharu_max: DEFAULT_KOHARU_MAX_BYTES,
            reader_max: DEFAULT_READER_MAX_BYTES,
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let Some(cmd) = args.first().map(String::as_str) else {
        print_usage();
        return ExitCode::FAILURE;
    };

    match cmd {
        "-h" | "--help" | "help" => {
            print_usage();
            ExitCode::SUCCESS
        }
        "lang-report" => match run_lang_report(&args[1..]) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("error: {err}");
                ExitCode::FAILURE
            }
        },
        "wasm-budget" => match run_wasm_budget(&args[1..]) {
            Ok(true) => ExitCode::SUCCESS,
            Ok(false) => ExitCode::FAILURE,
            Err(err) => {
                eprintln!("error: {err}");
                ExitCode::FAILURE
            }
        },
        other => {
            eprintln!("error: unknown subcommand '{other}'");
            print_usage();
            ExitCode::FAILURE
        }
    }
}

fn print_usage() {
    eprintln!(
        "Usage: cargo run --locked -p xtask -- <subcommand> [options]

Subcommands:
  lang-report                                  Report tracked file/byte counts by extension
  wasm-budget [--koharu-max N] [--reader-max N] Check built WASM sizes against byte budgets"
    );
}

fn repo_root() -> Result<PathBuf, String> {
    let out = Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .output()
        .map_err(|e| format!("failed to run git rev-parse: {e}"))?;
    if !out.status.success() {
        return Err("git rev-parse --show-toplevel failed".to_string());
    }
    let root = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok(PathBuf::from(root))
}

fn run_lang_report(args: &[String]) -> Result<(), String> {
    if args.iter().any(|a| a == "-h" || a == "--help") {
        println!("Usage: cargo run --locked -p xtask -- lang-report");
        return Ok(());
    }
    if let Some(arg) = args.first() {
        return Err(format!("unexpected argument for lang-report: {arg}"));
    }

    let root = repo_root()?;
    let out = Command::new("git")
        .current_dir(&root)
        .args(["ls-files", "-z"])
        .output()
        .map_err(|e| format!("failed to run git ls-files: {e}"))?;
    if !out.status.success() {
        return Err("git ls-files failed".to_string());
    }

    let mut entries = Vec::new();
    for raw in out.stdout.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let rel = String::from_utf8_lossy(raw).into_owned();
        let full = root.join(&rel);
        let Ok(meta) = fs::metadata(&full) else {
            continue;
        };
        if meta.is_file() {
            entries.push((rel, meta.len()));
        }
    }

    print!("{}", format_lang_report(&entries));
    Ok(())
}

fn file_extension_key(path: &str) -> String {
    match Path::new(path).extension().and_then(|e| e.to_str()) {
        Some(ext) if !ext.is_empty() => format!(".{}", ext.to_ascii_lowercase()),
        _ => "(no ext)".to_string(),
    }
}

fn is_generated_unicode_table(path: &str) -> bool {
    let norm = path.replace('\\', "/");
    norm == "crates/unicode-js/src/tables.rs"
        || norm.starts_with("crates/unicode-js/") && norm.ends_with(".rs") && norm.contains("table")
}

fn format_lang_report(entries: &[(String, u64)]) -> String {
    let mut by_ext: BTreeMap<String, ExtStats> = BTreeMap::new();
    let mut total_files = 0usize;
    let mut total_bytes = 0u64;
    let mut unicode_js_rs_bytes = 0u64;
    let mut unicode_js_table_bytes = 0u64;

    for (path, bytes) in entries {
        total_files += 1;
        total_bytes += *bytes;
        let ext = file_extension_key(path);
        let stat = by_ext.entry(ext.clone()).or_default();
        stat.files += 1;
        stat.bytes += *bytes;

        let norm = path.replace('\\', "/");
        if norm.starts_with("crates/unicode-js/") && ext == ".rs" {
            unicode_js_rs_bytes += *bytes;
            if is_generated_unicode_table(&norm) {
                unicode_js_table_bytes += *bytes;
            }
        }
    }

    let mut rows: Vec<(String, ExtStats)> = by_ext.into_iter().collect();
    rows.sort_by(|a, b| b.1.bytes.cmp(&a.1.bytes).then_with(|| a.0.cmp(&b.0)));

    let mut out = String::new();
    out.push_str("Tracked files by extension (sorted by bytes):\n");
    out.push_str(&format!(
        "{:<14} {:>8} {:>12} {:>7}\n",
        "Ext", "Files", "Bytes", "Share"
    ));
    for (ext, stat) in &rows {
        let pct = if total_bytes == 0 {
            0.0
        } else {
            (stat.bytes as f64 * 100.0) / total_bytes as f64
        };
        out.push_str(&format!(
            "{:<14} {:>8} {:>12} {:>6.2}%\n",
            ext, stat.files, stat.bytes, pct
        ));
    }
    out.push_str(&format!(
        "{:<14} {:>8} {:>12} {:>6.2}%\n",
        "TOTAL", total_files, total_bytes, 100.0
    ));

    let lookup = |key: &str| -> ExtStats {
        rows.iter()
            .find(|(ext, _)| ext == key)
            .map(|(_, s)| *s)
            .unwrap_or_default()
    };
    let rs = lookup(".rs");
    let ts = lookup(".ts");
    let cts = lookup(".cts");
    let ts_combined = ExtStats {
        files: ts.files + cts.files,
        bytes: ts.bytes + cts.bytes,
    };
    let rs_handwritten_bytes = rs.bytes.saturating_sub(unicode_js_table_bytes);

    out.push_str("\nSummary (Rust vs TypeScript):\n");
    out.push_str(&format!(
        "  Rust (.rs):              {:>5} files, {:>10} bytes\n",
        rs.files, rs.bytes
    ));
    out.push_str(&format!(
        "    - generated tables (crates/unicode-js/src/tables.rs): {} bytes (crate total .rs: {} bytes)\n",
        unicode_js_table_bytes, unicode_js_rs_bytes
    ));
    out.push_str(&format!(
        "    - Rust excluding generated unicode tables:          {} bytes\n",
        rs_handwritten_bytes
    ));
    out.push_str(&format!(
        "  TypeScript (.ts):        {:>5} files, {:>10} bytes\n",
        ts.files, ts.bytes
    ));
    out.push_str(&format!(
        "  TypeScript (.cts):       {:>5} files, {:>10} bytes\n",
        cts.files, cts.bytes
    ));
    out.push_str(&format!(
        "  TypeScript (.ts + .cts): {:>5} files, {:>10} bytes\n",
        ts_combined.files, ts_combined.bytes
    ));

    if ts_combined.bytes > 0 {
        let ratio_all = rs.bytes as f64 / ts_combined.bytes as f64;
        let ratio_hand = rs_handwritten_bytes as f64 / ts_combined.bytes as f64;
        out.push_str(&format!(
            "  Ratio (.rs / (.ts+.cts)): {ratio_all:.2}x (excluding generated unicode tables: {ratio_hand:.2}x)\n"
        ));
    }

    out
}

fn parse_budget_args(args: &[String]) -> Result<Option<BudgetConfig>, String> {
    let mut cfg = BudgetConfig::default();
    let mut i = 0usize;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                println!(
                    "Usage: cargo run --locked -p xtask -- wasm-budget [--koharu-max <bytes>] [--reader-max <bytes>]"
                );
                return Ok(None);
            }
            "--koharu-max" => {
                i += 1;
                let val = args
                    .get(i)
                    .ok_or_else(|| "--koharu-max requires a byte count".to_string())?;
                cfg.koharu_max = val
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --koharu-max value: {val}"))?;
            }
            "--reader-max" => {
                i += 1;
                let val = args
                    .get(i)
                    .ok_or_else(|| "--reader-max requires a byte count".to_string())?;
                cfg.reader_max = val
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --reader-max value: {val}"))?;
            }
            other => return Err(format!("unknown argument for wasm-budget: {other}")),
        }
        i += 1;
    }
    Ok(Some(cfg))
}

fn check_artifact_budget(name: &str, actual: Option<u64>, max: u64) -> (bool, String) {
    match actual {
        None => (
            false,
            format!("FAIL {name}: missing artifact (budget {max} bytes)"),
        ),
        Some(bytes) if bytes <= max => {
            let pct = if max == 0 {
                100.0
            } else {
                (bytes as f64 * 100.0) / max as f64
            };
            let headroom = max - bytes;
            (
                true,
                format!(
                    "PASS {name}: {bytes} / {max} bytes ({pct:.1}%, {headroom} bytes headroom)"
                ),
            )
        }
        Some(bytes) => {
            let over = bytes - max;
            (
                false,
                format!("FAIL {name}: {bytes} / {max} bytes (over budget by {over} bytes)"),
            )
        }
    }
}

fn run_wasm_budget(args: &[String]) -> Result<bool, String> {
    let Some(cfg) = parse_budget_args(args)? else {
        return Ok(true);
    };
    let root = repo_root()?;
    let koharu_path = root.join(KOHARU_WASM_REL);
    let reader_path = root.join(READER_WASM_REL);

    let koharu_size = fs::metadata(&koharu_path).ok().map(|m| m.len());
    let reader_size = fs::metadata(&reader_path).ok().map(|m| m.len());

    let (ok_k, msg_k) = check_artifact_budget(KOHARU_WASM_REL, koharu_size, cfg.koharu_max);
    let (ok_r, msg_r) = check_artifact_budget(READER_WASM_REL, reader_size, cfg.reader_max);

    println!("{msg_k}");
    println!("{msg_r}");

    Ok(ok_k && ok_r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_budget_args_defaults_and_overrides() {
        assert_eq!(
            parse_budget_args(&[]).unwrap(),
            Some(BudgetConfig::default())
        );
        let parsed = parse_budget_args(&[
            "--koharu-max".to_string(),
            "3000000".to_string(),
            "--reader-max".to_string(),
            "400000".to_string(),
        ])
        .unwrap()
        .unwrap();
        assert_eq!(
            parsed,
            BudgetConfig {
                koharu_max: 3_000_000,
                reader_max: 400_000
            }
        );
        assert!(parse_budget_args(&["--koharu-max".to_string()]).is_err());
        assert!(parse_budget_args(&["--bogus".to_string()]).is_err());
    }

    #[test]
    fn artifact_budget_checks_pass_fail_and_missing() {
        assert!(check_artifact_budget("a.wasm", Some(100), 100).0);
        assert!(!check_artifact_budget("a.wasm", Some(101), 100).0);
        assert!(!check_artifact_budget("a.wasm", None, 100).0);
    }

    #[test]
    fn lang_report_tracks_extensions_and_unicode_tables() {
        let entries = vec![
            ("crates/unicode-js/src/tables.rs".to_string(), 500),
            ("crates/unicode-js/src/lib.rs".to_string(), 100),
            ("crates/pipeline/src/lib.rs".to_string(), 400),
            ("frontend/app.ts".to_string(), 250),
            ("tests/app.test.cts".to_string(), 150),
            ("Makefile".to_string(), 50),
        ];
        let report = format_lang_report(&entries);
        assert!(report.contains("Rust (.rs):                  3 files,       1000 bytes"));
        assert!(report.contains("generated tables (crates/unicode-js/src/tables.rs): 500 bytes"));
        assert!(report.contains("Rust excluding generated unicode tables:          500 bytes"));
        assert!(report.contains("TypeScript (.ts):            1 files,        250 bytes"));
        assert!(report.contains("TypeScript (.cts):           1 files,        150 bytes"));
        assert!(report.contains("TypeScript (.ts + .cts):     2 files,        400 bytes"));
        assert!(report.contains("(no ext)"));
    }
}
