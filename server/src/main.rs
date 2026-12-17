mod assignment;
mod desktop;
mod model_install;
mod psd_manifest;
mod psd_output;
mod translate_index;

use lilyzono_script as script;
use serde_json::{Value, json};
use std::{
    env, io,
    path::{Path as FsPath, PathBuf},
};

const HELP_TEXT: &str = "\
lilyzono-web {version} — Web server, local desktop mode and CLI tools for Lilyzono.

USAGE:
  lilyzono-web                          Start web server on LILYZONO_HOST:PORT (default 127.0.0.1:8000)
  lilyzono-web desktop [--no-open]      Start local desktop server on 127.0.0.1:16342
  lilyzono-web translate-index ...      Translate .lzp project via local Index-Translate server
  lilyzono-web install-models ...       Install/verify local ONNX weights
  lilyzono-web script-read <ext> <file> Parse .txt/.docx/.xlsx script to JSON
  lilyzono-web psd-info <file>          Inspect PSD/PSB layer metadata
  lilyzono-web psd-write <dir>          Write layered PSD from directory
  lilyzono-web zip-write <dir>          Write layered ZIP archive from directory
  lilyzono-web psd-manifest             Format a PSD text-layer manifest JSON on stdin
  lilyzono-web assign-lines             Solve bubble line assignment from stdin JSON
  lilyzono-web --help | -h              Print this help message
  lilyzono-web --version | -V           Print version information

ENV:
  PORT            HTTP port for web server mode (default: 8000)
  LILYZONO_HOST   Bind address for web server mode (default: 127.0.0.1)
  LILYZONO_ROOT   Directory containing docs/ assets (defaults to exe dir or cwd)
";

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    if matches!(
        args.as_slice(),
        [flag] if flag == "--version" || flag == "-V"
    ) {
        println!("lilyzono-web {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if matches!(
        args.as_slice(),
        [flag] if flag == "--help" || flag == "-h" || flag == "help"
    ) {
        print!(
            "{}",
            HELP_TEXT.replace("{version}", env!("CARGO_PKG_VERSION"))
        );
        return Ok(());
    }
    if args == ["assign-lines"] {
        let evidence = serde_json::from_reader(io::stdin().lock())?;
        match assignment::solve(evidence) {
            Ok(plan) => println!("{}", serde_json::to_string(&plan)?),
            Err(detail) => {
                println!("{}", json!({"status":422,"detail":detail}));
                std::process::exit(1);
            }
        }
        return Ok(());
    }
    if let [action, extension, input] = args.as_slice()
        && action == "script-read"
    {
        use io::Read;
        let mut bytes = Vec::new();
        std::fs::File::open(input)?
            .take(script::MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)?;
        match script::parse(extension, &bytes) {
            Ok(pages) => println!("{}", serde_json::to_string(&pages)?),
            Err(script::Error(status, detail)) => {
                println!("{}", json!({"status": status, "detail": detail}));
                std::process::exit(1);
            }
        }
        return Ok(());
    }
    if let [action, path] = args.as_slice()
        && action == "psd-info"
    {
        use io::Read;
        let mut data = Vec::new();
        let limit = 180 * 1024 * 1024;
        std::fs::File::open(path)?
            .take(limit + 1)
            .read_to_end(&mut data)?;
        if data.len() as u64 > limit {
            return Err("PSD/PSB vượt 180 MB.".into());
        }
        let document = lilyzono_psd::read::OpenDocument::read(&data)?;
        println!("{}", serde_json::to_string(&document.info())?);
        return Ok(());
    }
    if let [action, path] = args.as_slice()
        && (action == "psd-write" || action == "zip-write")
    {
        let result = if action == "psd-write" {
            psd_output::command(FsPath::new(path))
        } else {
            psd_output::archive(FsPath::new(path))
        };
        match result {
            Ok(()) => println!("{}", json!({"ok": true})),
            Err(error) => {
                println!("{}", json!({"status": 422, "detail": error.to_string()}));
                std::process::exit(1);
            }
        }
        return Ok(());
    }
    if args.first().is_some_and(|arg| arg == "install-models") {
        match model_install::command(&args[1..]).await {
            Ok(value) => println!("{value}"),
            Err(error) => {
                println!("{}", json!({"status":422,"detail":error.to_string()}));
                std::process::exit(1);
            }
        }
        return Ok(());
    }
    if args == ["psd-manifest"] {
        let mut input: Value = serde_json::from_reader(std::io::stdin().lock())?;
        psd_manifest::format(&mut input)?;
        println!("{input}");
        return Ok(());
    }
    if args.first().is_some_and(|arg| arg == "translate-index") {
        match translate_index::command(&args[1..]).await {
            Ok(output) => println!("Đã lưu {}", output.display()),
            Err(error) => {
                eprintln!("Lỗi: {error}");
                std::process::exit(1);
            }
        }
        return Ok(());
    }
    let root = env::var_os("LILYZONO_ROOT")
        .map(PathBuf::from)
        .unwrap_or(desktop::resource_root()?)
        .canonicalize()?;
    if args.first().is_some_and(|arg| arg == "desktop") {
        let open = match args.as_slice() {
            [_] => true,
            [_, flag] if flag == "--no-open" => false,
            _ => return Err("desktop [--no-open]".into()),
        };
        return desktop::serve(&root, open).await;
    }
    if !args.is_empty() {
        return Err("Unknown Lilyzono command. Run `lilyzono-web --help` for usage.".into());
    }
    let port = env::var("PORT")
        .unwrap_or_else(|_| "8000".into())
        .parse::<u16>()?;
    let host = env::var("LILYZONO_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    desktop::serve_web(&root, &host, port).await
}
