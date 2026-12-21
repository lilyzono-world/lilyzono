//! The optional, app-owned Codex runtime. No package manager or scripts run here.

use super::Error;
use flate2::read::MultiGzDecoder;
use sha2::{Digest, Sha512};
use std::{
    ffi::OsStr,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read, Seek, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, MoveFileW};

const URL: &str = "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-win32-x64.tgz";
const SHA512: &str = "fb93d6a12cdcccfe29ab9222053492c9099ed246e9601458a8a6e967c971907dc89c46bddd694785810027fc967a6d73136fd86e81de178860a120bc023fa676";
const DIRECTORY: &str = "codex-0.179.0-win32-x64";
const ARCHIVE_BIN: &str = "package/vendor/x86_64-pc-windows-msvc/bin/";
const EXE: &str = "codex.exe";
const HELPERS: &[&str] = &[
    "codex-command-runner.exe",
    "codex-windows-sandbox-setup.exe",
];
const MAX_COMPRESSED: u64 = 512 * 1024 * 1024;
const MAX_PAYLOAD: u64 = 508_839_543;
const MAX_TAR_OVERHEAD: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 128;

fn ordinary(metadata: &Metadata) -> bool {
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
}

fn local_metadata(path: &Path) -> Result<Option<Metadata>, Error> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if ordinary(&metadata) => Ok(Some(metadata)),
        Ok(_) => Err(Error::Failed),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(Error::Failed),
    }
}

pub(super) fn executable(root: &Path) -> Result<PathBuf, Error> {
    if !cfg!(target_arch = "x86_64") {
        return Err(Error::Missing);
    }
    if !root.is_absolute() {
        return Err(Error::Failed);
    }
    let installed = root.join(DIRECTORY);
    for dir in [root, &installed] {
        match local_metadata(dir)? {
            Some(metadata) if metadata.is_dir() => (),
            Some(_) => return Err(Error::Failed),
            None => return Err(Error::Missing),
        }
    }
    let path = installed.join(EXE);
    match local_metadata(&path)? {
        Some(metadata) if metadata.is_file() && metadata.len() > 0 => (),
        Some(_) => return Err(Error::Failed),
        None => return Err(Error::Missing),
    }
    for helper in HELPERS {
        if local_metadata(&installed.join(helper))?.is_some_and(|metadata| !metadata.is_file()) {
            return Err(Error::Failed);
        }
    }
    Ok(path)
}

struct Staging(PathBuf);

impl Staging {
    fn create(root: &Path) -> Result<Self, Error> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        for _ in 0..16 {
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = root.join(format!(".codex-install-{}-{id}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
                Err(_) => return Err(Error::Failed),
            }
        }
        Err(Error::Failed)
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        // Only this install's freshly created directory, never a sibling or runtime.
        if local_metadata(&self.0).is_ok_and(|meta| meta.is_some_and(|meta| meta.is_dir())) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn time_left(deadline: Instant) -> Result<Duration, Error> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|remaining| !remaining.is_zero())
        .ok_or(Error::Timeout)
}

fn io_error(error: io::Error) -> Error {
    if error.kind() == io::ErrorKind::TimedOut
        || error
            .get_ref()
            .and_then(|e| e.downcast_ref::<ureq::Error>())
            .is_some_and(|e| matches!(e, ureq::Error::Timeout(_)))
    {
        Error::Timeout
    } else {
        Error::Failed
    }
}

/// The transfer is bounded before every write and only accepted at full EOF.
fn copy_verified(
    mut reader: impl Read,
    mut file: impl Write,
    max_size: u64,
    expected: &str,
    deadline: Instant,
) -> Result<(), Error> {
    let mut hasher = Sha512::new();
    let mut remaining = max_size;
    let mut buf = vec![0; 64 * 1024];
    loop {
        time_left(deadline)?;
        let count = reader.read(&mut buf).map_err(io_error)?;
        time_left(deadline)?;
        if count == 0 {
            break;
        }
        remaining = remaining.checked_sub(count as u64).ok_or(Error::Failed)?;
        hasher.update(&buf[..count]);
        file.write_all(&buf[..count]).map_err(io_error)?;
    }
    if format!("{:x}", hasher.finalize()) != expected {
        return Err(Error::Failed);
    }
    file.flush().map_err(io_error)?;
    time_left(deadline)?;
    Ok(())
}

fn download(file: &mut File, deadline: Instant) -> Result<(), Error> {
    use ureq::tls::{TlsConfig, TlsProvider};
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(0)
        .timeout_global(Some(time_left(deadline)?))
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .build(),
        )
        .build()
        .into();
    let mut response = agent
        .get(URL)
        .header(
            "User-Agent",
            concat!("Lilyzono-Desktop/", env!("CARGO_PKG_VERSION")),
        )
        .header("Accept-Encoding", "identity")
        .call()
        .map_err(|error| {
            if matches!(error, ureq::Error::Timeout(_)) || Instant::now() >= deadline {
                Error::Timeout
            } else {
                Error::Failed
            }
        })?;
    let headers = response.headers();
    if response.status() != 200
        || headers.contains_key("content-range")
        || headers
            .get("content-encoding")
            .is_some_and(|value| value != "identity")
        || headers.get("content-length").is_some_and(|value| {
            !value
                .to_str()
                .ok()
                .and_then(|value| value.parse::<u64>().ok())
                .is_some_and(|bytes| (1..=MAX_COMPRESSED).contains(&bytes))
        })
    {
        return Err(Error::Failed);
    }
    let reader = response
        .body_mut()
        .with_config()
        .limit(MAX_COMPRESSED + 1)
        .reader();
    copy_verified(reader, file, MAX_COMPRESSED, SHA512, deadline)
}

/// Bounds *all* inflated tar bytes, including headers and ignored files.
struct TarRead<R> {
    reader: R,
    remaining: u64,
    deadline: Instant,
}

impl<R: Read> Read for TarRead<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if Instant::now() >= self.deadline {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let max = buf.len().min(self.remaining.saturating_add(1) as usize);
        let n = self.reader.read(&mut buf[..max])?;
        self.remaining = self
            .remaining
            .checked_sub(n as u64)
            .ok_or_else(|| io::Error::other("runtime archive exceeds its unpacked budget"))?;
        Ok(n)
    }
}

fn approved_name(path: &str) -> Option<&'static str> {
    match path {
        "package/LICENSE" => Some("LICENSE"),
        "package/LICENSE.txt" => Some("LICENSE.txt"),
        "package/LICENSE.md" => Some("LICENSE.md"),
        _ => {
            let name = path.strip_prefix(ARCHIVE_BIN)?;
            if name == EXE {
                Some(EXE)
            } else {
                HELPERS.iter().copied().find(|&helper| helper == name)
            }
        }
    }
}

fn safe_tar_name(path: &str, directory: bool) -> bool {
    let path = if directory {
        path.strip_suffix('/').unwrap_or(path)
    } else {
        path
    };
    (path == "package" || path.starts_with("package/"))
        && path.split('/').all(|part| {
            !part.is_empty()
                && !part.ends_with('.')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        })
}

fn extract(
    reader: impl Read,
    dest: &Path,
    max_payload: u64,
    deadline: Instant,
) -> Result<(), Error> {
    let mut archive = tar::Archive::new(TarRead {
        reader: MultiGzDecoder::new(reader),
        remaining: max_payload + MAX_TAR_OVERHEAD,
        deadline,
    });
    let mut payload = 0u64;
    let mut has_exe = false;
    // Known package uses ordinary ustar records with short paths. Raw iteration
    // rejects extended records instead of allocating them or trusting their paths.
    for (index, entry) in archive.entries().map_err(io_error)?.raw(true).enumerate() {
        if index >= MAX_ENTRIES {
            return Err(Error::Failed);
        }
        let mut entry = entry.map_err(io_error)?;
        let kind = entry.header().entry_type();
        let size = entry.size();
        if (!kind.is_file() && !kind.is_dir()) || (kind.is_dir() && size != 0) {
            return Err(Error::Failed);
        }
        let path = entry.path_bytes();
        let path = std::str::from_utf8(&path).map_err(|_| Error::Failed)?;
        if !safe_tar_name(path, kind.is_dir()) {
            return Err(Error::Failed);
        }
        payload = payload
            .checked_add(size)
            .filter(|total| *total <= max_payload)
            .ok_or(Error::Failed)?;
        if kind.is_file()
            && let Some(name) = approved_name(path)
        {
            if size == 0 {
                return Err(Error::Failed);
            }
            let file = File::create_new(dest.join(name)).map_err(io_error)?;
            let mut file = io::BufWriter::new(file);
            if io::copy(&mut entry, &mut file).map_err(io_error)? != size {
                return Err(Error::Failed);
            }
            file.flush().map_err(io_error)?;
            has_exe |= name == EXE;
        }
    }
    if !has_exe {
        return Err(Error::Failed);
    }
    // tar consumes the first zero record. Read the second and any zero padding
    // to validate the gzip footer and reject trailing non-padding data.
    let mut reader = archive.into_inner();
    let mut buf = [0; 4096];
    let mut padding = 0;
    loop {
        let n = reader.read(&mut buf).map_err(io_error)?;
        if n == 0 {
            break;
        }
        if buf[..n].iter().any(|&b| b != 0) {
            return Err(Error::Failed);
        }
        padding += n;
    }
    if padding < 512 {
        return Err(Error::Failed);
    }
    time_left(deadline)?;
    Ok(())
}

fn promote(staged: &Path, dest: &Path) -> Result<(), Error> {
    fn wide(path: &OsStr) -> Vec<u16> {
        path.encode_wide().chain([0]).collect()
    }
    let from = wide(staged.as_os_str());
    let to = wide(dest.as_os_str());
    // MoveFileW refuses to replace even an empty destination directory. On the
    // same volume this publishes the directory in one rename.
    // SAFETY: both pointers refer to live, NUL-terminated paths for this call.
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
        return Err(Error::Failed);
    }
    Ok(())
}

pub(super) fn install(root: &Path, deadline: Instant) -> Result<(), Error> {
    time_left(deadline)?;
    if !cfg!(target_arch = "x86_64") {
        return Err(Error::Missing);
    }
    match executable(root) {
        Ok(_) => return Ok(()),
        Err(Error::Missing) => (),
        Err(error) => return Err(error),
    }
    fs::create_dir_all(root).map_err(io_error)?;
    if !local_metadata(root)?.is_some_and(|meta| meta.is_dir()) {
        return Err(Error::Failed);
    }
    let root = fs::canonicalize(root).map_err(io_error)?;
    let dest = root.join(DIRECTORY);
    if local_metadata(&dest)?.is_some() {
        return Err(Error::Failed);
    }
    let staging = Staging::create(&root)?;
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .share_mode(0)
        .open(staging.0.join("download.tgz"))
        .map_err(io_error)?;
    download(&mut file, deadline)?;
    file.rewind().map_err(io_error)?;
    let staged = staging.0.join("runtime");
    fs::create_dir(&staged).map_err(io_error)?;
    // The same exclusive handle that was hashed is the only input to extraction.
    extract(&mut file, &staged, MAX_PAYLOAD, deadline)?;
    drop(file);
    time_left(deadline)?;
    promote(&staged, &dest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use tar::{Builder, EntryType, Header};

    const BIN: &str = "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe";
    const HELPER: &str = "package/vendor/x86_64-pc-windows-msvc/bin/codex-command-runner.exe";
    const TEST_LIMIT: u64 = 128;

    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    fn temp() -> Staging {
        Staging::create(&std::env::temp_dir()).unwrap()
    }

    fn fixture(entries: &[(&str, EntryType, &[u8])]) -> Vec<u8> {
        let zip = GzEncoder::new(Vec::new(), Compression::fast());
        let mut tar = Builder::new(zip);
        for (name, kind, body) in entries {
            let mut header = Header::new_ustar();
            header.set_entry_type(*kind);
            header.set_size(body.len() as u64);
            // Fixtures may intentionally contain unsafe paths. Write the name
            // field directly so the builder cannot normalize them.
            assert!(name.len() < 100);
            header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
            header.set_cksum();
            tar.append(&header, *body).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap()
    }

    #[test]
    fn verified_copy_checks_digest_size_and_deadline() {
        let input = b"test package";
        let digest = format!("{:x}", Sha512::digest(input));
        let mut out = Vec::new();
        copy_verified(
            &input[..],
            &mut out,
            input.len() as u64,
            &digest,
            deadline(),
        )
        .unwrap();
        assert_eq!(out, input);
        out.clear();
        assert_eq!(
            copy_verified(&input[..], &mut out, 2, &digest, deadline()),
            Err(Error::Failed)
        );
        assert!(out.is_empty());
        assert_eq!(
            copy_verified(&input[..], &mut out, 1024, "wrong", deadline()),
            Err(Error::Failed)
        );
        assert_eq!(
            copy_verified(&input[..], &mut out, 1024, &digest, Instant::now()),
            Err(Error::Timeout)
        );
    }

    #[test]
    fn only_copies_approved_regular_files() {
        let dir = temp();
        let tar = fixture(&[
            ("package/", EntryType::Directory, b""),
            (
                "package/bin/codex.js",
                EntryType::Regular,
                b"never installed",
            ),
            ("package/LICENSE", EntryType::Regular, b"license"),
            (HELPER, EntryType::Regular, b"helper"),
            (BIN, EntryType::Regular, b"codex"),
        ]);
        extract(&tar[..], &dir.0, TEST_LIMIT, deadline()).unwrap();
        assert_eq!(fs::read(dir.0.join(EXE)).unwrap(), b"codex");
        assert_eq!(fs::read(dir.0.join(HELPERS[0])).unwrap(), b"helper");
        assert_eq!(fs::read(dir.0.join("LICENSE")).unwrap(), b"license");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 3);
    }

    #[test]
    fn rejects_unsafe_paths_links_duplicate_files_and_missing_executable() {
        for (path, kind) in [
            ("package/../../outside", EntryType::Regular),
            ("package//escape", EntryType::Regular),
            ("/package/escape", EntryType::Regular),
            ("package/foo:stream", EntryType::Regular),
            ("package/foo\\bar", EntryType::Regular),
            ("package/foo.", EntryType::Regular),
            (HELPER, EntryType::Symlink),
            (HELPER, EntryType::Link),
            ("package/ext", EntryType::XHeader),
            (BIN, EntryType::Regular),
        ] {
            let dir = temp();
            let tgz = fixture(&[
                (BIN, EntryType::Regular, b"codex"),
                (path, kind, b"replacement"),
            ]);
            assert_eq!(
                extract(&tgz[..], &dir.0, TEST_LIMIT, deadline()),
                Err(Error::Failed),
                "{path:?} {kind:?}"
            );
            assert_eq!(fs::read(dir.0.join(EXE)).unwrap(), b"codex");
        }
        let dir = temp();
        let tgz = fixture(&[(
            "package/vendor/other/bin/codex.exe",
            EntryType::Regular,
            b"codex",
        )]);
        assert_eq!(
            extract(&tgz[..], &dir.0, TEST_LIMIT, deadline()),
            Err(Error::Failed)
        );
        assert!(!dir.0.join(EXE).exists());
    }

    #[test]
    fn rejects_inflated_size_corruption_and_timeout() {
        let tar = fixture(&[
            (BIN, EntryType::Regular, b"codex"),
            ("package/ignored", EntryType::Regular, b"payload"),
        ]);
        let run = |bytes: &[u8], limit, until| {
            let dir = temp();
            extract(bytes, &dir.0, limit, until)
        };
        assert_eq!(run(&tar, 11, deadline()), Err(Error::Failed));
        assert_eq!(
            run(&tar[..tar.len() - 1], TEST_LIMIT, deadline()),
            Err(Error::Failed)
        );
        assert_eq!(run(&tar, TEST_LIMIT, Instant::now()), Err(Error::Timeout));
    }

    #[test]
    fn publishes_without_replacing_a_destination() {
        let temp = temp();
        let stage = Staging::create(&temp.0).unwrap();
        let root = temp.0.clone();
        let source = stage.0.join("runtime");
        fs::create_dir(&source).unwrap();
        fs::write(source.join(EXE), b"codex").unwrap();
        let dest = root.join(DIRECTORY);
        assert_eq!(executable(&root), Err(Error::Missing));
        fs::create_dir(&dest).unwrap();
        assert_eq!(promote(&source, &dest), Err(Error::Failed));
        assert!(source.is_dir());
        assert!(dest.is_dir());
        fs::remove_dir(&dest).unwrap();
        promote(&source, &dest).unwrap();
        assert_eq!(executable(&root), Ok(dest.join(EXE)));
        let owned = stage.0.clone();
        drop(stage);
        assert!(!owned.exists());
        assert_eq!(fs::read(dest.join(EXE)).unwrap(), b"codex");
    }
}
