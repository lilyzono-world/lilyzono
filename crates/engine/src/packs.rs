//! Optional runtimes the app downloads when asked.
//!
//! The ZIP ships ONNX Runtime with DirectML. Two other builds help on some
//! machines, and each comes as a pack of DLLs read out of the official PyPI
//! wheels with HTTP range requests (only the members ONNX Runtime loads), each
//! checked against its SHA-256 before use:
//!
//! - [`CUDA`]: NVIDIA cards. HighRes 2.6 s instead of 4.3 s on an RTX 4060.
//!   2.2 GB on disk, about 1.5 GB downloaded.
//! - [`OPENVINO`]: machines without a usable GPU. HighRes on the CPU in
//!   18.8 s instead of 30.9 s on an i7-13650HX. 79 MB.
//!
//! One ONNX Runtime library is loaded per process, so a pack is used from
//! the next start.

use flate2::read::DeflateDecoder;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

/// Written last, with the pack's id.
const MARKER: &str = "pack.txt";
/// Written when the pack's runtime failed on this machine, so the next start
/// uses the bundled one.
pub const FAILED: &str = "failed.txt";

pub struct Pack {
    /// Names the exact set of files; stored in pack.txt.
    pub id: &'static str,
    /// Folder under `<app data>/engine`.
    pub dir: &'static str,
    pub parts: &'static [Part],
}

pub const CUDA: Pack = Pack {
    id: "ort-1.24.4-cuda-12.9-cudnn-9.10.2",
    dir: "cuda",
    parts: &CUDA_PARTS,
};

pub const OPENVINO: Pack = Pack {
    id: "ort-openvino-1.24.1-openvino-2025.4.1",
    dir: "openvino",
    parts: &OPENVINO_PARTS,
};
const PYPI: &str = "https://files.pythonhosted.org/packages/";

pub struct Part {
    pub wheel: &'static str,
    pub member: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

impl Part {
    pub fn name(&self) -> &'static str {
        self.member.rsplit('/').next().unwrap_or(self.member)
    }
}

const fn part(wheel: &'static str, member: &'static str, bytes: u64, sha256: &'static str) -> Part {
    Part {
        wheel,
        member,
        bytes,
        sha256,
    }
}

/// The modules an ONNX Runtime CUDA session loads, measured on Windows 11
/// with a process module scan. nvrtc is optional for these two models but
/// cuDNN asks for it, so it stays.
const CUDA_PARTS: [Part; 15] = [
    part(
        "f2/86/70cecfdab1e963cc7f8c11e72040dfcd5cff85b1de2de74deba9611e0059/onnxruntime_gpu-1.24.4-cp312-cp312-win_amd64.whl",
        "onnxruntime/capi/onnxruntime.dll",
        15_431_712,
        "c63af7de44303e401b283457fdb510caa65756afa1e8c4f43f90195358c4294b",
    ),
    part(
        "f2/86/70cecfdab1e963cc7f8c11e72040dfcd5cff85b1de2de74deba9611e0059/onnxruntime_gpu-1.24.4-cp312-cp312-win_amd64.whl",
        "onnxruntime/capi/onnxruntime_providers_cuda.dll",
        312_608_800,
        "110929d2552bc775828e7a5c18c5ef9ab90898fc57a57868623fe2fe8c82d494",
    ),
    part(
        "f2/86/70cecfdab1e963cc7f8c11e72040dfcd5cff85b1de2de74deba9611e0059/onnxruntime_gpu-1.24.4-cp312-cp312-win_amd64.whl",
        "onnxruntime/capi/onnxruntime_providers_shared.dll",
        22_048,
        "f7ec022e2b5a5126f606db4b46da795cacc6cbae4788ed5188b046bbefc13717",
    ),
    part(
        "59/df/e7c3a360be4f7b93cee39271b792669baeb3846c58a4df6dfcf187a7ffab/nvidia_cuda_runtime_cu12-12.9.79-py3-none-win_amd64.whl",
        "nvidia/cuda_runtime/bin/cudart64_12.dll",
        583_680,
        "760c38928bbe5759f7b31ed6692599eb7ec83cedd5702e84c2b72028a89837e1",
    ),
    part(
        "20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl",
        "nvidia/cublas/bin/cublas64_12.dll",
        102_518_272,
        "52ce5ba0ec5327d39be6021f0f9362d2ed4d64d7206f9b5afc06398d827b8e82",
    ),
    part(
        "20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl",
        "nvidia/cublas/bin/cublasLt64_12.dll",
        668_673_536,
        "71705a7cf0923f4ab034d0d2620bbfc989ff669ac3d79f868b7a7c597ca559c5",
    ),
    part(
        "20/ee/29955203338515b940bd4f60ffdbc073428f25ef9bfbce44c9a066aedc5c/nvidia_cufft_cu12-11.4.1.4-py3-none-win_amd64.whl",
        "nvidia/cufft/bin/cufft64_11.dll",
        287_136_768,
        "5b90655ca9cdf5d91cbdf2c72b995ec937eed0aef2d6954370c711b45c929b35",
    ),
    part(
        "3d/90/0bd6e586701b3a890fd38aa71c387dab4883d619d6e5ad912ccbd05bfd67/nvidia_cudnn_cu12-9.10.2.21-py3-none-win_amd64.whl",
        "nvidia/cudnn/bin/cudnn64_9.dll",
        266_288,
        "9edbcdff73b0af070eb160b2ce66e59feca04aa017351d8eedcc5e8e149967d2",
    ),
    part(
        "3d/90/0bd6e586701b3a890fd38aa71c387dab4883d619d6e5ad912ccbd05bfd67/nvidia_cudnn_cu12-9.10.2.21-py3-none-win_amd64.whl",
        "nvidia/cudnn/bin/cudnn_engines_precompiled64_9.dll",
        513_926_688,
        "ebc2c1f74366b029a4350f7f9a3b109ccd5aa9b4ae02527950793dd29f7b74fb",
    ),
    part(
        "3d/90/0bd6e586701b3a890fd38aa71c387dab4883d619d6e5ad912ccbd05bfd67/nvidia_cudnn_cu12-9.10.2.21-py3-none-win_amd64.whl",
        "nvidia/cudnn/bin/cudnn_engines_runtime_compiled64_9.dll",
        20_201_008,
        "93ab6351ca0f2b6ca842f83d284e56c427525778c14657229801a13cf8121bd8",
    ),
    part(
        "3d/90/0bd6e586701b3a890fd38aa71c387dab4883d619d6e5ad912ccbd05bfd67/nvidia_cudnn_cu12-9.10.2.21-py3-none-win_amd64.whl",
        "nvidia/cudnn/bin/cudnn_graph64_9.dll",
        2_420_256,
        "a933efeb280a3252297f92d79f7e83003bcbc6f665872d11645d1dbbab9cb598",
    ),
    part(
        "3d/90/0bd6e586701b3a890fd38aa71c387dab4883d619d6e5ad912ccbd05bfd67/nvidia_cudnn_cu12-9.10.2.21-py3-none-win_amd64.whl",
        "nvidia/cudnn/bin/cudnn_heuristic64_9.dll",
        56_823_328,
        "458175f12771a35de0ea39c04250d727c2424d42a7ffe0bc987ae81204748fba",
    ),
    part(
        "3d/90/0bd6e586701b3a890fd38aa71c387dab4883d619d6e5ad912ccbd05bfd67/nvidia_cudnn_cu12-9.10.2.21-py3-none-win_amd64.whl",
        "nvidia/cudnn/bin/cudnn_ops64_9.dll",
        126_508_576,
        "851d8f4191a24b322b0be738d191a3159455f0da4db47a19f5cc7ad6e55edf61",
    ),
    part(
        "52/de/823919be3b9d0ccbf1f784035423c5f18f4267fb0123558d58b813c6ec86/nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl",
        "nvidia/cuda_nvrtc/bin/nvrtc-builtins64_129.dll",
        7_217_664,
        "c405226b0b394ed8bdc593bb1419b94a989f93248ed2873e8f2e0e27c1688ca1",
    ),
    part(
        "52/de/823919be3b9d0ccbf1f784035423c5f18f4267fb0123558d58b813c6ec86/nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl",
        "nvidia/cuda_nvrtc/bin/nvrtc64_120_0.dll",
        89_832_960,
        "0cc63349fedffeec1660b30955e8028b6e4e4c26cf1e41c56dc4569fd5eca82c",
    ),
];

/// ONNX Runtime built with OpenVINO, and the OpenVINO CPU plugin with the
/// ONNX frontend and TBB it needs.
const OPENVINO_PARTS: [Part; 9] = [
    part(
        "59/37/d301f2c68b19a9485ed5db3047e0fb52478f3e73eb08c7d2a7c61be7cc1c/onnxruntime_openvino-1.24.1-cp312-cp312-win_amd64.whl",
        "onnxruntime/capi/onnxruntime.dll",
        16_161_648,
        "66e62f7bebf65b048ff1a93c40a73df93c36f93ce5bb085076de92b1a1e754fd",
    ),
    part(
        "59/37/d301f2c68b19a9485ed5db3047e0fb52478f3e73eb08c7d2a7c61be7cc1c/onnxruntime_openvino-1.24.1-cp312-cp312-win_amd64.whl",
        "onnxruntime/capi/onnxruntime_providers_openvino.dll",
        1_351_024,
        "85bddbff00fb464d3fe2669993845769d42a8c570ddd947d20ad1aebe4096ef1",
    ),
    part(
        "59/37/d301f2c68b19a9485ed5db3047e0fb52478f3e73eb08c7d2a7c61be7cc1c/onnxruntime_openvino-1.24.1-cp312-cp312-win_amd64.whl",
        "onnxruntime/capi/onnxruntime_providers_shared.dll",
        22_384,
        "5cb1ffe332a2bca0f3957d0a484394d505b0cfdc048daee7a8d0568f86c697d3",
    ),
    part(
        "64/c2/582bd6d01fc6588bfe35c0f363d294a54daa4587cafe30e932fa51420d04/openvino-2025.4.1-20426-cp312-cp312-win_amd64.whl",
        "openvino/libs/openvino.dll",
        15_156_080,
        "28fc34988e653d3710a75c654be1a8a18f26c00c35809db3846ebe5083335082",
    ),
    part(
        "64/c2/582bd6d01fc6588bfe35c0f363d294a54daa4587cafe30e932fa51420d04/openvino-2025.4.1-20426-cp312-cp312-win_amd64.whl",
        "openvino/libs/openvino_intel_cpu_plugin.dll",
        41_650_544,
        "e4d224cd5b51905416a7c1687c7fea63f14fc282a07c53d2bdb76b555d2f87cd",
    ),
    part(
        "64/c2/582bd6d01fc6588bfe35c0f363d294a54daa4587cafe30e932fa51420d04/openvino-2025.4.1-20426-cp312-cp312-win_amd64.whl",
        "openvino/libs/openvino_onnx_frontend.dll",
        4_309_872,
        "287080fd413711e645667f4a3a56172a639fd999dd10ca700ce4c2a82d1449b7",
    ),
    part(
        "64/c2/582bd6d01fc6588bfe35c0f363d294a54daa4587cafe30e932fa51420d04/openvino-2025.4.1-20426-cp312-cp312-win_amd64.whl",
        "openvino/libs/tbb12.dll",
        192_880,
        "18866358d94d8657feabf3cd05e205904b6cee2da99a00a5e08f82eb7c41ad02",
    ),
    part(
        "64/c2/582bd6d01fc6588bfe35c0f363d294a54daa4587cafe30e932fa51420d04/openvino-2025.4.1-20426-cp312-cp312-win_amd64.whl",
        "openvino/libs/tbbbind_2_5.dll",
        210_800,
        "221f9395c808bdcbd5c9c30ec76b771da8e22a5af38700100c7a645aafd37e18",
    ),
    part(
        "64/c2/582bd6d01fc6588bfe35c0f363d294a54daa4587cafe30e932fa51420d04/openvino-2025.4.1-20426-cp312-cp312-win_amd64.whl",
        "openvino/libs/tbbmalloc.dll",
        110_960,
        "69a8a7206abd344bc18713e7c8fe305d35ae12f2ea466ac8b7c0cc5d254f35e3",
    ),
];

impl Pack {
    pub fn total_bytes(&self) -> u64 {
        self.parts.iter().map(|p| p.bytes).sum()
    }

    /// True when every file is in place from a finished install. Sizes only;
    /// the hashes were checked when the files were written.
    pub fn installed(&self, dir: &Path) -> bool {
        installed(dir, self.id, self.parts)
    }

    /// Fetches the pack from PyPI into `dir`.
    pub fn install(&self, dir: &Path, progress: impl FnMut(u64, u64)) -> Result<(), String> {
        install(dir, self.id, self.parts, &Http, PYPI, progress)
    }
}

pub(crate) fn installed(dir: &Path, id: &str, parts: &[Part]) -> bool {
    fs::read_to_string(dir.join(MARKER)).is_ok_and(|m| m.trim() == id)
        && parts
            .iter()
            .all(|p| fs::metadata(dir.join(p.name())).is_ok_and(|m| m.len() == p.bytes))
}

/// Where a wheel's bytes come from. Tests serve them from memory.
pub trait Source {
    fn len(&self, url: &str) -> Result<u64, String>;
    /// Bytes `start..start + count`.
    fn range(&self, url: &str, start: u64, count: u64) -> Result<Box<dyn Read + '_>, String>;
}

pub struct Http;

impl Source for Http {
    fn len(&self, url: &str) -> Result<u64, String> {
        let response = crate::files::http()
            .head(url)
            .call()
            .map_err(|e| format!("{url}: {e}"))?;
        response
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok()?.parse().ok())
            .ok_or_else(|| format!("{url}: no length"))
    }

    fn range(&self, url: &str, start: u64, count: u64) -> Result<Box<dyn Read + '_>, String> {
        if count == 0 {
            return Ok(Box::new(io::empty()));
        }
        let response = crate::files::http()
            .get(url)
            .header("Range", format!("bytes={start}-{}", start + count - 1))
            .call()
            .map_err(|e| format!("{url}: {e}"))?;
        if response.status() != 206 {
            return Err(format!(
                "{url}: range request answered {}",
                response.status()
            ));
        }
        Ok(Box::new(response.into_body().into_reader().take(count)))
    }
}

fn read_all(mut reader: Box<dyn Read + '_>) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    reader.read_to_end(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

fn u16_at(b: &[u8], at: usize) -> Result<u16, String> {
    b.get(at..at + 2)
        .map(|s| u16::from_le_bytes([s[0], s[1]]))
        .ok_or_else(|| "Truncated zip".into())
}

fn u32_at(b: &[u8], at: usize) -> Result<u32, String> {
    b.get(at..at + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .ok_or_else(|| "Truncated zip".into())
}

struct Entry {
    name: String,
    method: u16,
    compressed: u64,
    size: u64,
    offset: u64,
}

/// The central directory of a zip file, read from its end.
fn directory(source: &dyn Source, url: &str) -> Result<Vec<Entry>, String> {
    let len = source.len(url)?;
    let tail_len = len.min(65_557);
    let tail = read_all(source.range(url, len - tail_len, tail_len)?)?;
    let end = (0..tail.len().saturating_sub(21))
        .rev()
        .find(|&i| tail[i..i + 4] == [0x50, 0x4b, 0x05, 0x06])
        .ok_or("Not a zip file")?;
    let size = u32_at(&tail, end + 12)?;
    let offset = u32_at(&tail, end + 16)?;
    if size == u32::MAX || offset == u32::MAX {
        return Err("Zip64 archives are not supported".into());
    }
    let dir = read_all(source.range(url, offset.into(), size.into())?)?;
    let mut entries = Vec::new();
    let mut at = 0;
    while at + 46 <= dir.len() {
        if u32_at(&dir, at)? != 0x0201_4b50 {
            return Err("Bad zip directory".into());
        }
        let name_len = usize::from(u16_at(&dir, at + 28)?);
        let skip =
            name_len + usize::from(u16_at(&dir, at + 30)?) + usize::from(u16_at(&dir, at + 32)?);
        let name = dir
            .get(at + 46..at + 46 + name_len)
            .ok_or("Truncated zip")?;
        entries.push(Entry {
            name: String::from_utf8_lossy(name).into_owned(),
            method: u16_at(&dir, at + 10)?,
            compressed: u32_at(&dir, at + 20)?.into(),
            size: u32_at(&dir, at + 24)?.into(),
            offset: u32_at(&dir, at + 42)?.into(),
        });
        at += 46 + skip;
    }
    Ok(entries)
}

fn verified(path: &Path, part: &Part) -> bool {
    fs::metadata(path).is_ok_and(|m| m.len() == part.bytes)
        && File::open(path)
            .and_then(crate::files::digest)
            .is_ok_and(|d| d == part.sha256)
}

/// Extracts one member into `target`, checking size and SHA-256.
fn extract(
    source: &dyn Source,
    url: &str,
    entry: &Entry,
    part: &Part,
    target: &Path,
    progress: &mut dyn FnMut(u64),
) -> Result<(), String> {
    if entry.size != part.bytes {
        return Err(format!("{}: unexpected size in the wheel", part.name()));
    }
    let header = read_all(source.range(url, entry.offset, 30)?)?;
    if u32_at(&header, 0)? != 0x0403_4b50 {
        return Err("Bad zip entry".into());
    }
    let data =
        entry.offset + 30 + u64::from(u16_at(&header, 26)?) + u64::from(u16_at(&header, 28)?);
    let raw = source.range(url, data, entry.compressed)?;
    let mut reader: Box<dyn Read> = match entry.method {
        0 => raw,
        8 => Box::new(DeflateDecoder::new(raw)),
        m => return Err(format!("Unsupported zip method {m}")),
    };
    let partial = target.with_extension("part");
    let mut out = File::create(&partial).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    let mut written = 0u64;
    loop {
        let n = reader.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        out.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
        written += n as u64;
        progress(n as u64);
    }
    out.sync_all().map_err(|e| e.to_string())?;
    drop(out);
    if written != part.bytes || format!("{:x}", hash.finalize()) != part.sha256 {
        let _ = fs::remove_file(&partial);
        return Err(format!("SHA-256 mismatch for {}", part.name()));
    }
    fs::rename(&partial, target).map_err(|e| e.to_string())
}

/// Fetches whatever is missing. `progress(done, total)` counts bytes of the
/// extracted files.
pub fn install(
    dir: &Path,
    id: &str,
    parts: &[Part],
    source: &dyn Source,
    base: &str,
    mut progress: impl FnMut(u64, u64),
) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let _ = fs::remove_file(dir.join(MARKER));
    let _ = fs::remove_file(dir.join(FAILED));
    let total: u64 = parts.iter().map(|p| p.bytes).sum();
    let mut done = 0u64;
    let mut wheels: Vec<&str> = parts.iter().map(|p| p.wheel).collect();
    wheels.dedup();
    for wheel in wheels {
        let url = format!("{base}{wheel}");
        let mut entries: Option<Vec<Entry>> = None;
        for part in parts.iter().filter(|p| p.wheel == wheel) {
            let target = dir.join(part.name());
            if verified(&target, part) {
                done += part.bytes;
                progress(done, total);
                continue;
            }
            if entries.is_none() {
                entries = Some(directory(source, &url)?);
            }
            let entry = entries
                .as_ref()
                .and_then(|e| e.iter().find(|e| e.name == part.member))
                .ok_or_else(|| format!("{} is missing from {wheel}", part.member))?;
            extract(source, &url, entry, part, &target, &mut |n| {
                done += n;
                progress(done, total);
            })?;
        }
    }
    fs::write(dir.join(MARKER), id).map_err(|e| e.to_string())
}

/// The NVIDIA driver installs nvcuda.dll; without it CUDA cannot run.
pub fn driver_present() -> bool {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .is_some_and(|root| root.join("System32").join("nvcuda.dll").is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A zip made with Python's zipfile: a.txt stored ("hello"), dir/b.bin
    /// deflated (4096 bytes of 0..=255 repeated).
    const ZIP: &[u8] = include_bytes!("../tests/fixtures/two-members.zip");

    struct Memory;

    impl Source for Memory {
        fn len(&self, _: &str) -> Result<u64, String> {
            Ok(ZIP.len() as u64)
        }
        fn range(&self, _: &str, start: u64, count: u64) -> Result<Box<dyn Read + '_>, String> {
            let (start, count) = (start as usize, count as usize);
            Ok(Box::new(io::Cursor::new(
                ZIP[start..start + count].to_vec(),
            )))
        }
    }

    const fn b_part(sha256: &'static str) -> Part {
        part("w.whl", "dir/b.bin", 4096, sha256)
    }
    const B_SHA: &str = "c8f5d0341d54d951a71b136e6e2afcb14d11ed8489a7ae126a8fee0df6ecf193";

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lilyzono-cuda-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn members_are_extracted_and_verified() {
        let dir = temp("ok");
        let parts = [
            part(
                "w.whl",
                "a.txt",
                5,
                "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
            ),
            b_part(B_SHA),
        ];
        let mut last = (0, 0);
        install(&dir, "test", &parts, &Memory, "mem:", |d, t| last = (d, t)).unwrap();
        assert_eq!(last, (4101, 4101));
        assert_eq!(fs::read(dir.join("a.txt")).unwrap(), b"hello");
        let b = fs::read(dir.join("b.bin")).unwrap();
        assert!(b.iter().enumerate().all(|(i, &v)| v == i as u8));
        assert_eq!(fs::read_to_string(dir.join(MARKER)).unwrap(), "test");
        assert!(installed(&dir, "test", &parts));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_wrong_hash_leaves_nothing_behind() {
        let dir = temp("bad");
        let wrong = "0000000000000000000000000000000000000000000000000000000000000000";
        assert!(install(&dir, "test", &[b_part(wrong)], &Memory, "mem:", |_, _| {}).is_err());
        assert!(!dir.join("b.bin").exists() && !dir.join("b.part").exists());
        assert!(!dir.join(MARKER).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    /// cargo test -- --ignored: fetches the smallest real part from PyPI.
    #[test]
    #[ignore]
    fn pypi_serves_the_pinned_bytes() {
        let dir = temp("pypi");
        let cudart = CUDA
            .parts
            .iter()
            .find(|p| p.name() == "cudart64_12.dll")
            .unwrap();
        let parts = [part(
            cudart.wheel,
            cudart.member,
            cudart.bytes,
            cudart.sha256,
        )];
        install(&dir, "test", &parts, &Http, PYPI, |_, _| {}).unwrap();
        assert!(verified(&dir.join("cudart64_12.dll"), cudart));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_shipped_packs_are_complete() {
        assert_eq!(CUDA.total_bytes(), 2_204_171_584);
        assert_eq!(OPENVINO.total_bytes(), 79_166_192);
        for p in CUDA.parts.iter().chain(OPENVINO.parts) {
            assert_eq!(p.sha256.len(), 64);
            assert!(p.name().ends_with(".dll"));
        }
        assert!(!CUDA.installed(&temp("none")));
    }
}
