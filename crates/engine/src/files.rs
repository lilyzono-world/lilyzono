//! Pinned model downloads. A file is used only after its SHA-256 matches.

use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
    time::Duration,
};

/// A connection that brings nothing for this long is given up.
const SILENCE: Duration = Duration::from_secs(30);
/// Attempts in a row that bring nothing new before a download fails.
const ATTEMPTS: u32 = 3;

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

struct Answer {
    status: u16,
    /// Bytes still to come, 0 when the server does not say.
    length: u64,
    /// An empty chunk is the end.
    chunks: mpsc::Receiver<io::Result<Vec<u8>>>,
}

/// The answer to one request. It is read on a thread of its own, because the
/// HTTP client has no limit for a connection that is open and silent.
fn request(url: &str, from: u64) -> Result<Answer, String> {
    let (answer, answered) = mpsc::channel();
    let (body, chunks) = mpsc::sync_channel(4);
    let asked = url.to_owned();
    thread::spawn(move || {
        let mut request = http().get(&asked);
        if from > 0 {
            request = request.header("Range", format!("bytes={from}-"));
        }
        let response = match request.call() {
            Ok(response) => response,
            Err(error) => {
                let _ = answer.send(Err(error.to_string()));
                return;
            }
        };
        let length = response
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok()?.parse().ok())
            .unwrap_or(0);
        let _ = answer.send(Ok((response.status().as_u16(), length)));
        let mut reader = response.into_body().into_reader();
        loop {
            let mut buffer = vec![0u8; 1 << 20];
            let chunk = reader.read(&mut buffer).map(|n| {
                buffer.truncate(n);
                buffer
            });
            let last = chunk.as_ref().map_or(true, Vec::is_empty);
            if body.send(chunk).is_err() || last {
                return;
            }
        }
    });
    let (status, length) = answered
        .recv_timeout(SILENCE)
        .map_err(|_| "no answer".to_owned())??;
    Ok(Answer {
        status,
        length,
        chunks,
    })
}

/// Brings `part` closer to the whole file: what is there is kept when the
/// server can go on from it.
fn fetch(part: &Path, file: &Pinned, progress: &mut impl FnMut(u64, u64)) -> Result<(), String> {
    let there = fs::metadata(part).map_or(0, |m| m.len());
    let Answer {
        status,
        length,
        chunks,
    } = match request(file.url, there) {
        // Nothing follows what is there: the file is complete, or not this one.
        Err(error) if there > 0 && error.contains("416") => return Ok(()),
        answer => answer?,
    };
    let mut received = if status == 206 { there } else { 0 };
    let mut out = OpenOptions::new()
        .create(true)
        .write(true)
        .append(status == 206)
        .truncate(status != 206)
        .open(part)
        .map_err(|e| e.to_string())?;
    let total = if length > 0 {
        received + length
    } else {
        file.bytes
    };
    loop {
        let chunk = chunks
            .recv_timeout(SILENCE)
            .map_err(|_| "the connection went silent".to_owned())?
            .map_err(|e| e.to_string())?;
        if chunk.is_empty() {
            break;
        }
        out.write_all(&chunk).map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        progress(received, total);
    }
    out.sync_all().map_err(|e| e.to_string())?;
    if length > 0 && received < total {
        return Err("the connection was closed early".into());
    }
    Ok(())
}

/// Returns the local path of `file`, downloading it into `dir` when missing.
/// A download that breaks off goes on from where it stopped, also after the
/// app was closed. `progress` receives (received, total) in bytes.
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
    if file.sha256.is_empty() {
        // Nothing would tell the rest of another file apart.
        let _ = fs::remove_file(&part);
    }
    let size = || fs::metadata(&part).map_or(0, |m| m.len());
    let mut fruitless = 0;
    // What an earlier start left behind may not belong to this file. Only then
    // is a wrong file downloaded once more.
    let mut leftover = size() > 0;
    loop {
        let before = size();
        match fetch(&part, file, &mut progress) {
            Ok(()) if matches(file, &part) => break,
            Ok(()) => {
                let _ = fs::remove_file(&part);
                if !std::mem::take(&mut leftover) {
                    return Err(format!("SHA-256 mismatch for {}", file.name));
                }
            }
            Err(error) => {
                fruitless = if size() > before { 1 } else { fruitless + 1 };
                if fruitless >= ATTEMPTS {
                    return Err(format!("{}: {error}", file.url));
                }
                thread::sleep(Duration::from_secs(u64::from(fruitless)));
            }
        }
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

    /// Serves `body`, but closes each connection after `most` bytes of it.
    fn server(body: &'static [u8], most: usize) -> (&'static str, mpsc::Receiver<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        let (asked, requests) = mpsc::channel();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut head = Vec::new();
                let mut byte = [0];
                while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap() == 1 {
                    head.push(byte[0]);
                }
                let head = String::from_utf8(head).unwrap().to_lowercase();
                let range = head.lines().find_map(|l| l.strip_prefix("range: bytes="));
                let from = range.map_or(0, |r| r.trim_end_matches('-').parse().unwrap());
                let _ = asked.send(range.unwrap_or("").to_owned());
                let status = match range {
                    Some(_) if from >= body.len() => "416 Range Not Satisfiable",
                    Some(_) => "206 Partial Content",
                    None => "200 OK",
                };
                let rest = body.get(from..).unwrap_or_default();
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    rest.len()
                );
                let _ = stream.write_all(&rest[..rest.len().min(most)]);
            }
        });
        (url.leak(), requests)
    }

    #[test]
    fn a_broken_download_goes_on_from_where_it_stopped() {
        let dir = std::env::temp_dir().join(format!("lilyzono-resume-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let body = b"0123456789";
        let (url, requests) = server(body, 4);
        let pinned = Pinned {
            name: "y.onnx",
            url,
            sha256: digest(&body[..]).unwrap().leak(),
            bytes: 10,
        };
        let mut seen = Vec::new();
        let path = ensure(&dir, &pinned, |received, total| {
            seen.push((received, total))
        })
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), body);
        assert_eq!(requests.try_iter().collect::<Vec<_>>(), ["", "4-", "8-"]);
        assert_eq!(seen, [(4, 10), (8, 10), (10, 10)]);

        // What another version left behind is replaced by the right file.
        let (part, whole) = (dir.join("y.onnx.part"), dir.join("y.onnx"));
        for left in [&b"abc"[..], b"a file longer than this one"] {
            fs::remove_file(&whole).unwrap();
            fs::write(&part, left).unwrap();
            ensure(&dir, &pinned, |_, _| {}).unwrap();
            assert_eq!(fs::read(&whole).unwrap(), body);
        }

        // A server that sends something else is not asked forever.
        fs::remove_file(&whole).unwrap();
        let wrong = Pinned {
            url: server(b"9876543210", 10).0,
            ..pinned
        };
        let error = ensure(&dir, &wrong, |_, _| {}).unwrap_err();
        assert!(error.contains("SHA-256"), "{error}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[ignore = "asks huggingface.co"]
    fn huggingface_sends_the_rest_of_a_model() {
        for file in [HIGHRES, LAMA] {
            let answer = request(file.url, file.bytes - 1000).unwrap();
            assert_eq!((answer.status, answer.length), (206, 1000));
            let rest: usize = answer.chunks.iter().map(|chunk| chunk.unwrap().len()).sum();
            assert_eq!(rest, 1000);
        }
    }
}
