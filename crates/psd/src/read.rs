use photocraft_psd::{
    ColorMode, LayerNode, LayerRecord, PsdError, PsdFile, RgbaImage, VersionedDescriptor,
    descriptor::Value,
};
use serde::Serialize;

const MAX_PIXELS: u64 = 24_000_000;
const MAX_LAYER_PIXELS: u64 = 50_000_000;

#[derive(Serialize)]
pub struct OpenLayer {
    index: Option<usize>,
    name: String,
    left: i32,
    top: i32,
    width: u32,
    height: u32,
    visible: bool,
    opacity: u8,
    blend: String,
    text: Option<String>,
    children: Option<Vec<Self>>,
}

#[derive(Serialize)]
pub struct OpenInfo {
    format: &'static str,
    depth: u16,
    width: u32,
    height: u32,
    layers: Vec<OpenLayer>,
    simplified: bool,
}

pub struct OpenDocument(PsdFile);

impl OpenDocument {
    pub fn dimensions(&self) -> (u32, u32) {
        (self.0.header.width, self.0.header.height)
    }

    pub fn read(data: &[u8]) -> Result<Self, PsdError> {
        let (file, _) = PsdFile::from_bytes_and_merged_preflight(
            data,
            |file| {
                let header = &file.header;
                if !matches!(header.depth, 8 | 16 | 32)
                    || !matches!(header.color_mode, ColorMode::Rgb | ColorMode::Grayscale)
                {
                    return Err(PsdError::LimitExceeded(
                        "PSD/PSB must use RGB or grayscale at 8, 16 or 32 bits",
                    ));
                }
                if u64::from(header.width) * u64::from(header.height) > MAX_PIXELS
                    || header.width > 16_384
                    || header.height > 16_384
                    || file.layers().len() > 512
                {
                    return Err(PsdError::LimitExceeded("PSD exceeds the editor size limit"));
                }
                let mut pixels = 0_u64;
                for layer in file.layers() {
                    let (width, height) = layer.rect.size()?;
                    if width > 16_384 || height > 16_384 {
                        return Err(PsdError::LimitExceeded("PSD layer is too large"));
                    }
                    pixels += width as u64 * height as u64;
                    if pixels > MAX_LAYER_PIXELS {
                        return Err(PsdError::LimitExceeded(
                            "PSD layers exceed the editor size limit",
                        ));
                    }
                }
                Ok(false)
            },
            |_| false,
        )?;
        Ok(Self(file))
    }

    pub fn info(&self) -> OpenInfo {
        let file = &self.0;
        let (width, height) = (file.header.width, file.header.height);
        let mut layers: Vec<_> = file
            .layer_tree_max_depth(32)
            .iter()
            .map(|node| open_layer(file, node))
            .collect();
        if layers.is_empty() {
            layers.push(OpenLayer {
                index: None,
                name: "Ảnh nền".into(),
                left: 0,
                top: 0,
                width,
                height,
                visible: true,
                opacity: 255,
                blend: "norm".into(),
                text: None,
                children: None,
            });
        }
        let simplified = file.header.depth != 8
            || file.layers().iter().any(|record| {
                record.clipping != 0
                    || record.layer_mask().is_some()
                    || [b"vmsk", b"vsms", b"lfx2", b"lrFX", b"SoLd"]
                        .iter()
                        .any(|key| record.block(key).is_some())
            });
        OpenInfo {
            format: if file.header.version.is_psb() {
                "psb"
            } else {
                "psd"
            },
            depth: file.header.depth,
            width,
            height,
            layers,
            simplified,
        }
    }

    pub fn pixels(&self, index: Option<usize>) -> Result<RgbaImage, PsdError> {
        let Some(index) = index else {
            return self.0.composite_rgba8();
        };
        let layer = self
            .0
            .layer(index)
            .ok_or(PsdError::LimitExceeded("Unknown PSD layer"))?;
        let mut image = layer.rgba8()?;
        if layer
            .record
            .layer_mask()
            .is_some_and(|mask| !mask.disabled())
        {
            for channel in [-2, -3] {
                if layer.record.channel(channel).is_some() {
                    let (width, height) = layer.record.channel_rect(channel).size()?;
                    if width as u64 * height as u64 > MAX_PIXELS {
                        return Err(PsdError::LimitExceeded(
                            "PSD mask exceeds the editor size limit",
                        ));
                    }
                }
            }
            if let Some(mask) = layer.user_mask() {
                let mask = mask?;
                for (i, pixel) in image.data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    let x =
                        image.left as i64 + (i % image.width as usize) as i64 - mask.left as i64;
                    let y = image.top as i64 + (i / image.width as usize) as i64 - mask.top as i64;
                    let coverage =
                        if x >= 0 && y >= 0 && x < mask.width as i64 && y < mask.height as i64 {
                            mask.data[y as usize * mask.width as usize + x as usize]
                        } else {
                            mask.default_value
                        };
                    pixel[3] = ((u16::from(pixel[3]) * u16::from(coverage) + 127) / 255) as u8;
                }
            }
        }
        Ok(image)
    }

    pub fn type_data(&self, index: usize) -> Option<&[u8]> {
        let record = self.0.layers().get(index)?;
        let data = &record.block(b"TySh")?.data;
        (data.len() <= 1024 * 1024).then_some(data.as_slice())
    }
}

fn type_string(record: &LayerRecord) -> Option<String> {
    let data = &record.block(b"TySh")?.data;
    if data.len() > 1024 * 1024 {
        return None;
    }
    let (descriptor, _) = VersionedDescriptor::parse_prefix(data.get(52..)?).ok()?;
    let Value::Text(content) = descriptor.descriptor.get("Txt ")? else {
        return None;
    };
    Some(
        content
            .to_string_lossy()
            .replace("\r\n", "\n")
            .replace('\r', "\n"),
    )
}

fn open_layer(file: &PsdFile, node: &LayerNode) -> OpenLayer {
    let index = node.index();
    let record = &file.layers()[index];
    let rect = record.rect;
    let folder = node.is_group();
    let mode = record
        .section_divider()
        .and_then(|section| section.blend_mode)
        .unwrap_or(record.blend_mode);
    OpenLayer {
        index: Some(index),
        name: record.name(),
        left: rect.left,
        top: rect.top,
        width: rect.width().max(0) as u32,
        height: rect.height().max(0) as u32,
        visible: record.is_visible(),
        opacity: record.opacity,
        blend: String::from_utf8_lossy(&mode.key()).into_owned(),
        text: type_string(record),
        children: folder.then(|| {
            node.children()
                .iter()
                .map(|child| open_layer(file, child))
                .collect()
        }),
    }
}
