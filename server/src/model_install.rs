use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    error::Error,
    fs::{self, File},
    io::{self, Write},
    path::Path,
    time::Duration,
};

#[derive(Deserialize)]
struct Weight {
    group: String,
    name: String,
    url: String,
    sha256: String,
}

fn digest(path: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

async fn install(
    client: &reqwest::Client,
    root: &Path,
    offline: Option<&Path>,
    item: &Weight,
) -> Result<(), Box<dyn Error>> {
    let folder = root.join(&item.group);
    fs::create_dir_all(&folder)?;
    let target = folder.join(&item.name);
    if target.is_file() && digest(&target)? == item.sha256 {
        return Ok(());
    }
    let mut temp = tempfile::NamedTempFile::new_in(folder)?;
    if let Some(source) = offline {
        io::copy(
            &mut File::open(source.join(&item.group).join(&item.name))?,
            temp.as_file_mut(),
        )?;
    } else {
        let mut body = client
            .get(&item.url)
            .send()
            .await?
            .error_for_status()?
            .bytes_stream();
        while let Some(chunk) = body.next().await {
            temp.write_all(&chunk?)?;
        }
    }
    temp.flush()?;
    if digest(temp.path())? != item.sha256 {
        return Err(format!("SHA-256 không khớp: {}/{}", item.group, item.name).into());
    }
    temp.persist(target)?;
    Ok(())
}

pub async fn command(args: &[String]) -> Result<Value, Box<dyn Error>> {
    let [kind, root, options @ ..] = args else {
        return Err(
            "install-models <translation|manga-ocr> <models-dir> [--from-folder DIR]".into(),
        );
    };
    if !matches!(kind.as_str(), "translation" | "manga-ocr") {
        return Err("Nhóm model không hợp lệ.".into());
    }
    let offline = match options {
        [] => None,
        [key, path] if key == "--from-folder" => Some(Path::new(path)),
        _ => return Err("Tùy chọn model không hợp lệ.".into()),
    };
    let dest = Path::new(root);
    let items: Vec<Weight> = serde_json::from_str(include_str!("model_files.json"))?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(120))
        .build()?;
    let mut groups = Vec::new();
    for item in items {
        let bundle = match item.group.as_str() {
            "manga-ocr" => "manga-ocr",
            _ => "translation",
        };
        if bundle != kind {
            continue;
        }
        install(&client, dest, offline, &item).await?;
        if !groups.contains(&item.group) {
            groups.push(item.group);
        }
    }
    Ok(json!({"installed":groups}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn failed_offline_verification_preserves_previous_model() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("models");
        let source = temp.path().join("offline");
        for dir in [&output, &source] {
            fs::create_dir_all(dir.join("manga-ocr")).unwrap();
        }
        let target = output.join("manga-ocr/model.onnx");
        let incoming = source.join("manga-ocr/model.onnx");
        fs::write(&target, b"old").unwrap();
        fs::write(&incoming, b"broken").unwrap();
        let item = Weight {
            group: "manga-ocr".into(),
            name: "model.onnx".into(),
            url: String::new(),
            sha256: format!("{:x}", Sha256::digest(b"verified")),
        };
        let client = reqwest::Client::new();
        assert!(
            install(&client, &output, Some(&source), &item)
                .await
                .is_err()
        );
        assert_eq!(fs::read(&target).unwrap(), b"old");
        fs::write(&incoming, b"verified").unwrap();
        install(&client, &output, Some(&source), &item)
            .await
            .unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"verified");
        fs::remove_file(incoming).unwrap();
        install(&client, &output, Some(&source), &item)
            .await
            .unwrap();
    }
}
