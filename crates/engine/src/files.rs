//! Pinned model downloads. A file is used only after its SHA-256 matches.

use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

#[derive(Clone, Copy)]
pub struct Pinned {
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
}

pub const HIGHRES: Pinned = Pinned {
    name: "koharu-layout-highres.onnx",
    url: "https://huggingface.co/erdeneetemp/koharu-layout-highres-onnx/resolve/a5818861f184f496c2e45063c9542ffb7abccd37/model.onnx",
    sha256: "b2f8807dfd00adc82233f4456e79a32fdc32d658ddb2a7a0182c523c638e52ea",
    bytes: 174_648_069,
};

pub const LAMA: Pinned = Pinned {
    name: "lama-manga.onnx",
    url: "https://huggingface.co/mayocream/lama-manga-onnx/resolve/b55497aadbfcb9740e1ed16f008268d71b4f3f79/lama-manga.onnx",
    sha256: "4512adab295ee5a5e02ccd1bdf8d45dccbac88309d9cff1532ffd5de876f02a4",
    bytes: 207_482_644,
};

/// HTTP client for downloads: native TLS with the system's certificate store
/// (SChannel on Windows). ureq defaults to rustls, which this crate does not
/// build, so without this every request would panic.
pub(crate) fn http() -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .provider(ureq::tls::TlsProvider::NativeTls)
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .new_agent()
}

pub fn digest(mut reader: impl Read) -> io::Result<String> {
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(hex::encode(hash.finalize()))
}

fn matches(file: &Pinned, path: &Path) -> bool {
    // An empty pin accepts the file as downloaded from the commit-pinned URL.
    file.sha256.is_empty()
        || File::open(path)
            .and_then(digest)
            .is_ok_and(|d| d == file.sha256)
}

/// Returns the local path of `file`, downloading it into `dir` when missing.
/// `progress` receives (received, total) in bytes.
pub fn ensure(
    dir: &Path,
    file: &Pinned,
    mut progress: impl FnMut(u64, u64),
) -> Result<PathBuf, String> {
    let target = dir.join(file.name);
    if target.is_file() && matches(file, &target) {
        return Ok(target);
    }
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let part = dir.join(format!("{}.part", file.name));
    let response = http()
        .get(file.url)
        .call()
        .map_err(|e| format!("{}: {e}", file.url))?;
    let total = response
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse().ok())
        .unwrap_or(file.bytes);
    let mut body = response.into_body().into_reader();
    let mut out = File::create(&part).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    let mut received = 0u64;
    loop {
        let n = body.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        out.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
        received += n as u64;
        progress(received, total);
    }
    out.sync_all().map_err(|e| e.to_string())?;
    drop(out);
    let actual = hex::encode(hash.finalize());
    if !file.sha256.is_empty() && actual != file.sha256 {
        let _ = fs::remove_file(&part);
        return Err(format!("SHA-256 mismatch for {}", file.name));
    }
    fs::rename(&part, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shipped_models_are_pinned() {
        for file in [HIGHRES, LAMA] {
            assert_eq!(file.sha256.len(), 64);
            assert!(file.bytes > 100_000_000);
        }
    }

    #[test]
    fn digest_is_lowercase_hex_sha256() {
        assert_eq!(
            digest(&b"abc"[..]).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn verified_files_are_not_downloaded_again() {
        let dir = std::env::temp_dir().join(format!("lilyzono-engine-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("x.onnx"), b"abc").unwrap();
        let pinned = Pinned {
            name: "x.onnx",
            url: "not-a-url",
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            bytes: 3,
        };
        assert_eq!(
            ensure(&dir, &pinned, |_, _| {}).unwrap(),
            dir.join("x.onnx")
        );
        fs::write(dir.join("x.onnx"), b"tampered").unwrap();
        assert!(ensure(&dir, &pinned, |_, _| {}).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
