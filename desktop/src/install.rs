//! Self-update: download the release ZIP, check it against the SHA-256 file
//! published with it, and swap the files next to `Lilyzono.exe`.
//!
//! Windows lets a running program and its loaded DLLs be renamed but not
//! overwritten, so each file being replaced is first renamed to `*.old`; the
//! next start removes those. A failure part-way puts the old files back.

use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

/// Staging folder inside the install folder, so the final moves are renames
/// on one volume.
pub const STAGING: &str = ".update";
const OLD_SUFFIX: &str = ".old";
const EXE: &str = "Lilyzono.exe";
/// The speech models of v0.10.1 to v0.16.0, 103 MB in the folder `speech`. An
/// update only adds and replaces files, so these would stay for good.
const OLD_SPEECH: [&str; 9] = [
    "vi-encoder.onnx",
    "vi-decoder.onnx",
    "vi-joiner.onnx",
    "vi-tokens.txt",
    "en-encoder.onnx",
    "en-decoder.onnx",
    "en-joiner.onnx",
    "en-tokens.txt",
    "silero-vad.onnx",
];
/// The ZIP is about 126 MB; anything far larger is not ours.
pub const MAX_ZIP_BYTES: u64 = 512 * 1024 * 1024;

/// True when the app can write next to itself (not the case under
/// Program Files without elevation).
pub fn writable(dir: &Path) -> bool {
    let probe = dir.join(".lilyzono-write-test");
    let ok = fs::write(&probe, b"").is_ok();
    let _ = fs::remove_file(&probe);
    ok
}

/// The hex digest from a `sha256sum`-style line ("<hex>  <name>").
pub fn parse_checksum(text: &str) -> Option<String> {
    let hex = text.split_whitespace().next()?.to_ascii_lowercase();
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then_some(hex)
}

/// Copies `reader` to `out`, returning the SHA-256 of what was written.
/// `progress` gets the bytes copied so far.
pub fn copy_hashed(
    mut reader: impl Read,
    mut out: impl Write,
    limit: u64,
    mut progress: impl FnMut(u64),
) -> io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut done = 0u64;
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        done += read as u64;
        if done > limit {
            return Err(io::Error::other("download is larger than expected"));
        }
        hash.update(&buffer[..read]);
        out.write_all(&buffer[..read])?;
        progress(done);
    }
    out.flush()?;
    Ok(hex::encode(hash.finalize()))
}

/// Unpacks the release ZIP into `staging` and returns the files it holds,
/// relative to the install folder. Entries that would land outside it are
/// refused, and the archive must contain the app itself.
pub fn extract(zip: &Path, staging: &Path) -> io::Result<Vec<PathBuf>> {
    let mut archive = zip::ZipArchive::new(fs::File::open(zip)?).map_err(io::Error::other)?;
    let mut files = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(io::Error::other)?;
        let raw = entry.name_raw().to_vec();
        let shown = String::from_utf8_lossy(&raw);
        let Some(relative) = entry.enclosed_name() else {
            return Err(io::Error::other(format!("unsafe path in update: {shown}")));
        };
        if relative.as_os_str().is_empty() || relative.starts_with(STAGING) {
            return Err(io::Error::other(format!(
                "unexpected path in update: {shown}"
            )));
        }
        let target = staging.join(&relative);
        if entry.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        io::copy(&mut entry, &mut fs::File::create(&target)?)?;
        files.push(relative);
    }
    if !files
        .iter()
        .any(|f| f.as_os_str().eq_ignore_ascii_case(EXE))
    {
        return Err(io::Error::other("the update does not contain Lilyzono.exe"));
    }
    Ok(files)
}

fn old_name(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(OLD_SUFFIX);
    path.with_file_name(name)
}

/// Moves the staged files into `dest`. Existing files are renamed to `*.old`
/// first; if any step fails, everything moved so far is put back.
pub fn apply(staging: &Path, files: &[PathBuf], dest: &Path) -> io::Result<()> {
    // (target, its previous version if there was one)
    let mut done: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let result = (|| {
        for relative in files {
            let target = dest.join(relative);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let previous = if target.exists() {
                let old = old_name(&target);
                // A leftover from an earlier update that could not be removed
                // at start is still in use; renaming over it would fail.
                if old.exists() {
                    fs::remove_file(&old)?;
                }
                fs::rename(&target, &old)?;
                Some(old)
            } else {
                None
            };
            done.push((target.clone(), previous));
            fs::rename(staging.join(relative), &target)?;
        }
        Ok(())
    })();
    if result.is_err() {
        for (target, previous) in done.into_iter().rev() {
            if let Some(old) = previous {
                let _ = fs::remove_file(&target);
                let _ = fs::rename(&old, &target);
            } else {
                let _ = fs::remove_file(&target);
            }
        }
    }
    result
}

/// Removes what an earlier update left behind: `*.old` files (now unused),
/// the staging folder and speech models no longer used. Best effort; called
/// at start.
pub fn cleanup(dest: &Path) {
    let _ = fs::remove_dir_all(dest.join(STAGING));
    for name in OLD_SPEECH {
        let _ = fs::remove_file(dest.join("speech").join(name));
    }
    let mut pending = vec![(dest.to_path_buf(), 0)];
    while let Some((dir, depth)) = pending.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() && depth < 2 {
                pending.push((path, depth + 1));
            } else if kind.is_file()
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.ends_with(OLD_SUFFIX) && n.len() > OLD_SUFFIX.len())
            {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

/// Downloads, verifies, unpacks and installs `asset` into `dest`.
/// `progress` gets (done, total) bytes of the ZIP; total is 0 when unknown.
#[cfg(windows)]
pub fn install(
    asset: &crate::update::Asset,
    dest: &Path,
    mut progress: impl FnMut(u64, u64),
) -> Result<(), String> {
    use std::time::Duration;
    let agent = crate::update::agent(Duration::from_secs(15 * 60));
    let user_agent = concat!("Lilyzono-Desktop/", env!("CARGO_PKG_VERSION"));
    let text = agent
        .get(&asset.sha256)
        .header("User-Agent", user_agent)
        .call()
        .map_err(|e| format!("checksum: {e}"))?
        .body_mut()
        .with_config()
        .limit(4096)
        .read_to_string()
        .map_err(|e| format!("checksum: {e}"))?;
    let expected = parse_checksum(&text).ok_or("the checksum file is not valid")?;

    let staging = dest.join(STAGING);
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let zip_path = staging.join(crate::update::ASSET_NAME);
    let mut response = agent
        .get(&asset.zip)
        .header("User-Agent", user_agent)
        .call()
        .map_err(|e| format!("download: {e}"))?;
    let total = response
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let file = fs::File::create(&zip_path).map_err(|e| e.to_string())?;
    let reader = response
        .body_mut()
        .with_config()
        .limit(MAX_ZIP_BYTES)
        .reader();
    let actual = copy_hashed(reader, io::BufWriter::new(file), MAX_ZIP_BYTES, |done| {
        progress(done, total)
    })
    .map_err(|e| format!("download: {e}"))?;
    if actual != expected {
        let _ = fs::remove_dir_all(&staging);
        return Err("the download does not match its published checksum".into());
    }

    let unpacked = staging.join("files");
    let files = extract(&zip_path, &unpacked).map_err(|e| e.to_string())?;
    apply(&unpacked, &files, dest).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir_all(&staging);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lilyzono-install-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn zip_of(path: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = zip::ZipWriter::new(fs::File::create(path).unwrap());
        for (name, data) in entries {
            writer
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn checksums_are_parsed_strictly() {
        let hex = "57e9f11b73437bef7a309496135d4c1f96b1a8e9ddba60013fa27bfc1d788681";
        assert_eq!(
            parse_checksum(&format!("{hex}  Lilyzono-Windows-x64.zip\r\n")).as_deref(),
            Some(hex)
        );
        assert_eq!(parse_checksum(&hex.to_uppercase()).as_deref(), Some(hex));
        for bad in ["", "abc", &hex[1..], &format!("{}g", &hex[1..])] {
            assert_eq!(parse_checksum(bad), None, "{bad}");
        }
    }

    #[test]
    fn copy_hashes_and_enforces_the_limit() {
        let mut out = Vec::new();
        let mut seen = 0;
        let hash = copy_hashed(&b"abc"[..], &mut out, 10, |n| seen = n).unwrap();
        assert_eq!(
            hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!((out.as_slice(), seen), (&b"abc"[..], 3));
        assert!(copy_hashed(&b"abcdef"[..], Vec::new(), 4, |_| {}).is_err());
    }

    #[test]
    fn update_replaces_files_and_keeps_the_old_ones_until_cleanup() {
        let root = temp("apply");
        let dest = root.join("app");
        fs::create_dir_all(dest.join("licenses")).unwrap();
        fs::write(dest.join("Lilyzono.exe"), b"old exe").unwrap();
        fs::write(dest.join("licenses/a.txt"), b"old a").unwrap();
        fs::write(dest.join("mine.txt"), b"kept").unwrap();
        fs::create_dir_all(dest.join("speech")).unwrap();
        fs::write(dest.join("speech/vi-encoder.onnx"), b"old model").unwrap();
        let zip = root.join("u.zip");
        zip_of(
            &zip,
            &[
                ("Lilyzono.exe", b"new exe"),
                ("licenses/a.txt", b"new a"),
                ("licenses/b.txt", b"b"),
                ("speech/vi.tzf.gz", b"new model"),
            ],
        );

        let staging = dest.join(STAGING).join("files");
        let files = extract(&zip, &staging).unwrap();
        apply(&staging, &files, &dest).unwrap();
        assert_eq!(fs::read(dest.join("Lilyzono.exe")).unwrap(), b"new exe");
        assert_eq!(fs::read(dest.join("licenses/a.txt")).unwrap(), b"new a");
        assert_eq!(fs::read(dest.join("licenses/b.txt")).unwrap(), b"b");
        assert_eq!(fs::read(dest.join("Lilyzono.exe.old")).unwrap(), b"old exe");

        cleanup(&dest);
        assert!(!dest.join("Lilyzono.exe.old").exists());
        assert!(!dest.join("licenses/a.txt.old").exists());
        assert!(!dest.join(STAGING).exists());
        assert!(!dest.join("speech/vi-encoder.onnx").exists());
        assert!(dest.join("speech/vi.tzf.gz").exists());
        assert_eq!(fs::read(dest.join("mine.txt")).unwrap(), b"kept");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_failed_update_restores_the_previous_files() {
        let root = temp("rollback");
        let dest = root.join("app");
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join("Lilyzono.exe"), b"old exe").unwrap();
        let staging = root.join("staging");
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("Lilyzono.exe"), b"new exe").unwrap();
        // The second file is missing from staging, so its move fails.
        let files = [PathBuf::from("Lilyzono.exe"), PathBuf::from("missing.dll")];
        assert!(apply(&staging, &files, &dest).is_err());
        assert_eq!(fs::read(dest.join("Lilyzono.exe")).unwrap(), b"old exe");
        assert!(!dest.join("Lilyzono.exe.old").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn archives_must_stay_inside_and_contain_the_app() {
        let root = temp("extract");
        let zip = root.join("bad.zip");
        zip_of(&zip, &[("../evil.txt", b"x"), ("Lilyzono.exe", b"y")]);
        assert!(extract(&zip, &root.join("out")).is_err());
        assert!(!root.join("evil.txt").exists());
        zip_of(&zip, &[("readme.txt", b"x")]);
        assert!(extract(&zip, &root.join("out2")).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
