//! Packs the built website for the Windows app (`desktop/src/studio.rs`): a ZIP
//! whose entries are named after the address they answer. Besides `dist/site`
//! it holds what Studio takes from other hosts, pinned in
//! `desktop/offline/files.json` and `package.json`.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const SITE: &str = "lilyzono.pages.dev";
/// WebGPU workers load this from a CDN: Cloudflare Pages refuses files this large.
const ORT: &str = "ort-wasm-simd-threaded.asyncify.wasm";

pub fn run(root: &Path, output: &Path) -> Result<String, String> {
    let mut entries: BTreeMap<String, PathBuf> = BTreeMap::new();
    let site = root.join("dist/site");
    if !site.join("index.html").is_file() {
        return Err("dist/site is not built, run npm run build".into());
    }
    add_folder(&site, SITE, &mut entries).map_err(|e| format!("dist/site: {e}"))?;

    let offline = root.join("desktop/offline");
    let pins = json(&offline.join("files.json"))?;
    for (address, file) in strings(&pins, "stylesheets")? {
        entries.insert(address, offline.join(file));
    }
    for (address, hash) in strings(&pins, "fonts")? {
        let path = root.join("dist/app-fonts").join(&address);
        let bytes = fs::read(&path)
            .map_err(|e| format!("{address}: {e}, run node tools/fetch_app_fonts.ts"))?;
        if format!("{:x}", Sha256::digest(&bytes)) != hash {
            return Err(format!("{address} does not match its pinned hash"));
        }
        entries.insert(address, path);
    }
    let package = json(&root.join("package.json"))?;
    let version = package["devDependencies"]["onnxruntime-web"]
        .as_str()
        .ok_or("package.json has no onnxruntime-web version")?;
    entries.insert(
        format!("cdn.jsdelivr.net/npm/onnxruntime-web@{version}/dist/{ORT}"),
        root.join("node_modules/onnxruntime-web/dist").join(ORT),
    );

    write_pack(&entries, output).map_err(|e| format!("{}: {e}", output.display()))?;
    let size = fs::metadata(output).map_err(|e| e.to_string())?.len();
    Ok(format!(
        "{}: {} files, {size} bytes",
        output.display(),
        entries.len()
    ))
}

fn json(path: &Path) -> Result<Value, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))
}

fn strings(pins: &Value, key: &str) -> Result<Vec<(String, String)>, String> {
    let table = pins[key]
        .as_object()
        .ok_or_else(|| format!("files.json has no {key}"))?;
    table
        .iter()
        .map(|(name, value)| {
            let text = value
                .as_str()
                .ok_or_else(|| format!("files.json: {name} is not text"))?;
            Ok((name.clone(), text.to_string()))
        })
        .collect()
}

fn add_folder(dir: &Path, prefix: &str, out: &mut BTreeMap<String, PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|name| io::Error::other(format!("{name:?} is not UTF-8")))?;
        let address = format!("{prefix}/{name}");
        if entry.file_type()?.is_dir() {
            add_folder(&entry.path(), &address, out)?;
        } else {
            out.insert(address, entry.path());
        }
    }
    Ok(())
}

/// Entries are sorted and carry no dates, so the same files give the same pack.
fn write_pack(entries: &BTreeMap<String, PathBuf>, output: &Path) -> io::Result<()> {
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut writer = ZipWriter::new(io::BufWriter::new(File::create(output)?));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .last_modified_time(zip::DateTime::default());
    for (address, path) in entries {
        writer
            .start_file(address.as_str(), options)
            .map_err(io::Error::other)?;
        let bytes = fs::read(path)
            .map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", path.display())))?;
        writer.write_all(&bytes)?;
    }
    writer.finish().map_err(io::Error::other)?.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_web_font_stylesheet_studio_asks_for_is_pinned() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let pins = json(&root.join("desktop/offline/files.json")).unwrap();
        let sheets = strings(&pins, "stylesheets").unwrap();
        let mut asked = 0;
        for file in [
            "frontend/pages/index.html",
            "frontend/local-typeset/preset-fonts.ts",
        ] {
            let text = fs::read_to_string(root.join(file)).unwrap();
            for part in text.split("https://fonts.googleapis.com/css2").skip(1) {
                let query = part.split(['"', '\'']).next().unwrap();
                let address = format!("fonts.googleapis.com/css2{}", query.replace("&amp;", "&"));
                assert!(
                    sheets.iter().any(|(pinned, _)| *pinned == address),
                    "{file} asks for {address}, which desktop/offline/files.json does not have"
                );
                asked += 1;
            }
        }
        assert_eq!(asked, sheets.len());

        // Every font a stylesheet names is pinned, and nothing else is.
        let mut named = std::collections::BTreeSet::new();
        for (_, sheet) in &sheets {
            let css = fs::read_to_string(root.join("desktop/offline").join(sheet)).unwrap();
            for part in css.split("url(https://").skip(1) {
                named.insert(part.split(')').next().unwrap().to_string());
            }
        }
        let fonts: std::collections::BTreeSet<_> = strings(&pins, "fonts")
            .unwrap()
            .into_iter()
            .map(|(address, _)| address)
            .collect();
        assert_eq!(named, fonts);
    }

    #[test]
    fn the_same_files_give_the_same_pack() {
        let dir = std::env::temp_dir().join(format!("lilyzono-pack-{}", std::process::id()));
        fs::create_dir_all(dir.join("in/sub")).unwrap();
        fs::write(dir.join("in/a.html"), "a").unwrap();
        fs::write(dir.join("in/sub/b.js"), "b").unwrap();
        let mut entries = BTreeMap::new();
        add_folder(&dir.join("in"), "host", &mut entries).unwrap();
        assert_eq!(
            entries.keys().collect::<Vec<_>>(),
            ["host/a.html", "host/sub/b.js"]
        );
        write_pack(&entries, &dir.join("1.pack")).unwrap();
        write_pack(&entries, &dir.join("2.pack")).unwrap();
        assert_eq!(
            fs::read(dir.join("1.pack")).unwrap(),
            fs::read(dir.join("2.pack")).unwrap()
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
