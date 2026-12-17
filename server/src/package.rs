use std::{env, fs, io, path::Path};

use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const CLOUDFLARE_SAFE_BYTES: u64 = 24 * 1024 * 1024;

pub fn create(root: &Path, output: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let output = root.join(output);
    let parent = output.parent().ok_or("Missing output directory")?;
    fs::create_dir_all(parent)?;

    write_package(root, parent, &output, true)?;
    let size = fs::metadata(&output)?.len();
    if size >= CLOUDFLARE_SAFE_BYTES {
        write_package(root, parent, &output, false)?;
    }
    println!(
        "{} · {} bytes",
        output.display(),
        fs::metadata(&output)?.len()
    );
    Ok(())
}

fn resolve_bridge_binary(root: &Path) -> Result<std::path::PathBuf, Box<dyn std::error::Error>> {
    let exe_name = if cfg!(target_os = "windows") {
        "lilyzono-web.exe"
    } else {
        "lilyzono-web"
    };
    let release_bin = root.join("target").join("release").join(exe_name);
    if release_bin.is_file() {
        return Ok(release_bin);
    }
    Ok(env::current_exe()?)
}

fn write_package(
    root: &Path,
    parent: &Path,
    output: &Path,
    include_wllama: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut zip = ZipWriter::new(tempfile::NamedTempFile::new_in(parent)?);
    for entry in [
        "Lilyzono.jsx",
        "font-picker.jsxinc",
        "native-typeset.jsxinc",
        "HUONG-DAN.txt",
        "Mo-Lilyzono.cmd",
    ] {
        add(&mut zip, &root.join("photoshop").join(entry), entry)?;
    }
    let bridge_name = if cfg!(target_os = "windows") {
        "lilyzono-web.exe"
    } else {
        "lilyzono-web"
    };
    add(&mut zip, &resolve_bridge_binary(root)?, bridge_name)?;
    add(
        &mut zip,
        &root.join("crates/psd/LICENSE-KOHARU"),
        "licenses/Koharu.txt",
    )?;
    add(
        &mut zip,
        &root.join("photoshop/worker.html"),
        "docs/photoshop-worker.html",
    )?;
    add(
        &mut zip,
        &root.join("build/photoshop-runtime/photoshop-worker.js"),
        "docs/assets/photoshop-worker.js",
    )?;
    for entry in [
        "index.html",
        "styles.css",
        "disclaimer.html",
        "local-typeset.html",
        "manifest.webmanifest",
        "_headers",
    ] {
        let name = format!("docs/{entry}");
        add(&mut zip, &root.join("dist/site").join(entry), &name)?;
    }
    for dir in ["assets", "licenses", "model-licenses"] {
        let name = format!("docs/{dir}");
        add_directory(&mut zip, &root.join("dist/site").join(dir), &name, include_wllama)?;
    }
    zip.finish()?.persist(output)?;
    Ok(())
}

fn add(
    zip: &mut ZipWriter<tempfile::NamedTempFile>,
    source: &Path,
    entry: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    zip.start_file(format!("Lilyzono/{entry}"), options)?;
    io::copy(&mut fs::File::open(source)?, zip)?;
    Ok(())
}

fn add_directory(
    zip: &mut ZipWriter<tempfile::NamedTempFile>,
    source: &Path,
    entry: &str,
    include_wllama: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut files = fs::read_dir(source)?.collect::<Result<Vec<_>, _>>()?;
    files.sort_by_key(|file| file.file_name());
    for item in files {
        let kind = item.file_type()?;
        let name = format!("{entry}/{}", item.file_name().to_string_lossy());
        if kind.is_dir() && item.file_name() != "__pycache__" {
            if !include_wllama && name == "docs/assets/wllama" {
                continue;
            }
            add_directory(zip, &item.path(), &name, include_wllama)?;
        } else if kind.is_file() {
            add(zip, &item.path(), &name)?;
        }
    }
    Ok(())
}
