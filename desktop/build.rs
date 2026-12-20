use std::{env, path::Path, process::Command};

/// Scripts of the pages in src/ui.rs. Node.js removes their types.
const PAGE_SCRIPTS: [&str; 4] = ["page", "splash", "update", "companion"];
const BUILD_SCRIPT: &str = "../tools/build_script.ts";

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={BUILD_SCRIPT}");
    println!("cargo:rerun-if-changed=../tools/strip_types.ts");
    let out = env::var("OUT_DIR").expect("Cargo sets OUT_DIR");
    for name in PAGE_SCRIPTS {
        let source = format!("pages/{name}.ts");
        println!("cargo:rerun-if-changed={source}");
        let status = Command::new("node")
            .args([
                "--disable-warning=ExperimentalWarning",
                BUILD_SCRIPT,
                &source,
            ])
            .arg(Path::new(&out).join(format!("{name}.js")))
            .status()
            .expect("run node: building the Windows app needs Node.js 22.18+ on PATH");
        assert!(
            status.success(),
            "node could not remove the types from {source}"
        );
    }
    #[cfg(all(windows, target_env = "msvc"))]
    {
        println!("cargo:rerun-if-changed=Lilyzono.ico");
        tauri_winres::WindowsResource::new()
            .set_icon("Lilyzono.ico")
            .set("ProductName", "Lilyzono")
            .set("FileDescription", "Lilyzono Studio")
            .set("OriginalFilename", "Lilyzono.exe")
            .compile()
            .expect("embed the Windows icon and version information");
    }
}
