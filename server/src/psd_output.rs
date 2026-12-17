use std::{
    fs::File,
    io::{self, BufReader, Write},
    path::{Path, PathBuf},
};

use image::{ImageReader, RgbaImage};
use lilyzono_psd::{Document, Layer};
use serde::Deserialize;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

#[derive(Deserialize)]
struct LayerFile {
    path: PathBuf,
    #[serde(flatten)]
    layer: Layer,
}

#[derive(Deserialize)]
struct Input {
    composite: PathBuf,
    layers: Vec<LayerFile>,
}

fn rgba(path: &Path) -> Result<RgbaImage, image::ImageError> {
    Ok(ImageReader::new(BufReader::new(File::open(path)?))
        .with_guessed_format()?
        .decode()?
        .into_rgba8())
}

pub fn command(output: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let input: Input = serde_json::from_reader(io::stdin().lock())?;
    let composite = rgba(&input.composite)?;
    let mut document = Document::new(composite.width(), composite.height())?;
    for file in input.layers {
        let pixels = rgba(&file.path)?;
        let mut layer = file.layer;
        (layer.width, layer.height) = pixels.dimensions();
        document.layer(layer, pixels.into_raw())?;
    }
    let psd = document.finish(composite.into_raw())?;
    let mut temp = temporary_output(output)?;
    temp.write_all(&psd)?;
    temp.persist(output)?;
    Ok(())
}

fn temporary_output(output: &Path) -> io::Result<tempfile::NamedTempFile> {
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    tempfile::NamedTempFile::new_in(parent)
}

#[derive(Deserialize)]
struct ArchiveEntry {
    name: String,
    path: PathBuf,
}

pub fn archive(output: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let entries: Vec<ArchiveEntry> = serde_json::from_reader(io::stdin().lock())?;
    let mut temp = temporary_output(output)?;
    let mut archive = ZipWriter::new(temp.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for entry in entries {
        if entry.name.is_empty() || entry.name.contains(['/', '\\', '\0']) {
            return Err("Tên tệp ZIP không hợp lệ.".into());
        }
        archive.start_file(entry.name, options)?;
        io::copy(&mut BufReader::new(File::open(entry.path)?), &mut archive)?;
    }
    archive.finish()?;
    temp.persist(output)?;
    Ok(())
}
