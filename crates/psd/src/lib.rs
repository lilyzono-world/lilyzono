mod engine_data;
pub mod read;

use photocraft_psd::{
    BlendMode, Descriptor, GroupSpec, LayerSpec, PixelData, PsdBuilder, TaggedBlock,
    VersionedDescriptor,
    descriptor::{Id, UnicodeString, Value},
};
use serde::Deserialize;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Align {
    #[serde(rename = "left")]
    Start,
    #[serde(rename = "right")]
    End,
    #[default]
    Center,
    #[serde(
        alias = "justifyLeft",
        alias = "justifyCenter",
        alias = "justifyRight",
        alias = "justifyAll"
    )]
    Justify,
}

#[derive(Deserialize)]
pub struct Text {
    pub text: String,
    pub font: String,
    pub size: f64,
    pub leading: f64,
    pub bounds: [f64; 4],
    pub transform: Option<[f64; 6]>,
    pub fill: [u8; 3],
    #[serde(default)]
    pub align: Align,
    #[serde(default)]
    pub italic: bool,
    #[serde(default)]
    pub bold: bool,
    pub stroke: Option<Stroke>,
}

#[derive(Deserialize)]
pub struct Stroke {
    pub width: f64,
    pub color: [u8; 3],
}

#[derive(Deserialize)]
pub struct Layer {
    pub name: String,
    #[serde(default)]
    pub left: i32,
    #[serde(default)]
    pub top: i32,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default = "visible")]
    pub visible: bool,
    #[serde(default = "opaque")]
    pub opacity: u8,
    #[serde(default)]
    pub blend: String,
    pub text: Option<Text>,
    #[serde(default)]
    pub type_data: Vec<u8>,
}

fn visible() -> bool {
    true
}
fn opaque() -> u8 {
    255
}

pub struct Document {
    width: u32,
    height: u32,
    builder: PsdBuilder,
    texts: i32,
}

impl Document {
    pub fn new(width: u32, height: u32) -> Result<Self, String> {
        if width == 0 || height == 0 || width > 30_000 || height > 30_000 {
            return Err("Kích thước ảnh vượt giới hạn PSD.".into());
        }
        Ok(Self {
            width,
            height,
            builder: PsdBuilder::new(width, height).resolution(72.0),
            texts: 0,
        })
    }

    pub fn layer(&mut self, layer: Layer, rgba: Vec<u8>) -> Result<(), String> {
        if rgba.len() as u64 != 4 * u64::from(layer.width) * u64::from(layer.height) {
            return Err("Dữ liệu ảnh của lớp PSD không hợp lệ.".into());
        }
        let mut spec = LayerSpec::new(
            layer.name,
            layer.left,
            layer.top,
            layer.width,
            layer.height,
            PixelData::Rgba8(rgba),
        );
        spec.visible = layer.visible;
        spec.opacity = layer.opacity;
        spec.blend_mode = blend(&layer.blend);
        if let Some(text) = layer.text {
            spec.extra_blocks = type_blocks(text, self.texts);
            self.texts += 1;
        } else if !layer.type_data.is_empty() {
            spec.extra_blocks.push(block(*b"TySh", layer.type_data));
            self.texts += 1;
        }
        self.builder.push_layer(spec);
        Ok(())
    }

    pub fn begin_group(&mut self, name: String) {
        self.builder.begin_group(GroupSpec::new(name));
    }

    pub fn group(&mut self, name: String, visible: bool, opacity: u8, mode: &str) {
        let mut spec = GroupSpec::new(name);
        spec.visible = visible;
        spec.opacity = opacity;
        if !mode.is_empty() {
            spec.blend_mode = blend(mode);
        }
        self.builder.begin_group(spec);
    }

    pub fn end_group(&mut self) -> Result<(), String> {
        self.builder
            .end_group()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    pub fn finish(mut self, composite: Vec<u8>) -> Result<Vec<u8>, String> {
        if composite.len() as u64 != 4 * u64::from(self.width) * u64::from(self.height) {
            return Err("Dữ liệu xem trước PSD không hợp lệ.".into());
        }
        self.builder.composite(PixelData::Rgba8(composite));
        self.builder
            .build()
            .and_then(|file| file.to_bytes())
            .map_err(|error| error.to_string())
    }
}

fn blend(value: &str) -> BlendMode {
    match value {
        "multiply" => BlendMode::Multiply,
        "screen" => BlendMode::Screen,
        "darken" => BlendMode::Darken,
        "lighten" => BlendMode::Lighten,
        key => key
            .as_bytes()
            .try_into()
            .map(BlendMode::from_key)
            .unwrap_or_default(),
    }
}

// Photoshop stores a type layer's transform and edit information in TySh.
// Descriptor and padding conventions follow Koharu's blocks.rs.
fn type_blocks(text: Text, index: i32) -> Vec<TaggedBlock> {
    let [left, top, width, height] = text.bounds;
    let contents = text.text.replace("\r\n", "\r").replace('\n', "\r");
    let paragraphs = format!("{contents}\r");
    let fonts = ["AdobeInvisFont".into(), text.font];
    let [r, g, b] = text.fill.map(|value| f32::from(value) / 255.0);
    let runs = [engine_data::Run {
        length: paragraphs.encode_utf16().count(),
        font: 1,
        faux_bold: text.bold,
        faux_italic: text.italic,
        size: text.size,
        fill: [r, g, b, 1.0],
    }];
    let engine = engine_data::encode(&engine_data::Type {
        text: &paragraphs,
        runs: &runs,
        fonts: &fonts,
        align: text.align,
        rtl: false,
        leading: text.leading,
        vertical: false,
        shape: engine_data::Shape::Box(width, height),
    });
    let bounds = |class| {
        Value::Descriptor(
            Descriptor::new(class)
                .with("Left", unit(b"#Pnt", 0.0))
                .with("Top ", unit(b"#Pnt", 0.0))
                .with("Rght", unit(b"#Pnt", width))
                .with("Btom", unit(b"#Pnt", height)),
        )
    };
    let descriptor = Descriptor::new("TxLr")
        .with("Txt ", Value::Text(UnicodeString::new_nul(&contents)))
        .with("textGridding", enumeration("textGridding", "None"))
        .with("Ornt", enumeration("Ornt", "Hrzn"))
        .with("AntA", enumeration("Annt", "antiAliasSharp"))
        .with("bounds", bounds("bounds"))
        .with("boundingBox", bounds("boundingBox"))
        .with("TextIndex", Value::Integer(index))
        .with("EngineData", Value::RawData(engine));
    let warp = Descriptor::new("warp")
        .with("warpStyle", enumeration("warpStyle", "warpNone"))
        .with("warpValue", Value::Double(0.0))
        .with("warpPerspective", Value::Double(0.0))
        .with("warpPerspectiveOther", Value::Double(0.0))
        .with("warpRotate", enumeration("Ornt", "Hrzn"));
    let mut body = 1i16.to_be_bytes().to_vec();
    for part in text.transform.unwrap_or([1.0, 0.0, 0.0, 1.0, left, top]) {
        body.extend(part.to_be_bytes());
    }
    body.extend(50i16.to_be_bytes());
    body.extend(VersionedDescriptor::new(descriptor).to_bytes());
    body.extend(1i16.to_be_bytes());
    body.extend(VersionedDescriptor::new(warp).to_bytes());
    body.extend([0; 16]);
    let mut blocks = vec![block(*b"TySh", body)];
    if let Some(stroke) = text.stroke {
        blocks.push(stroke_block(stroke));
    }
    blocks
}

fn stroke_block(
    Stroke {
        width,
        color: [r, g, b],
    }: Stroke,
) -> TaggedBlock {
    let rgb = Descriptor::new("RGBC")
        .with("Rd  ", Value::Double(r.into()))
        .with("Grn ", Value::Double(g.into()))
        .with("Bl  ", Value::Double(b.into()));
    let stroke = Descriptor::new("FrFX")
        .with("enab", Value::Boolean(true))
        .with("present", Value::Boolean(true))
        .with("showInDialog", Value::Boolean(true))
        .with("Styl", enumeration("FStl", "CtrF"))
        .with("PntT", enumeration("FrFl", "SClr"))
        .with("Md  ", enumeration("BlnM", "Nrml"))
        .with("Opct", unit(b"#Prc", 100.0))
        .with("Sz  ", unit(b"#Pxl", width))
        .with("Clr ", Value::Descriptor(rgb));
    let effects = Descriptor::new("null")
        .with("masterFXSwitch", Value::Boolean(true))
        .with("Scl ", unit(b"#Prc", 100.0))
        .with("FrFX", Value::Descriptor(stroke));
    let mut body = 0u32.to_be_bytes().to_vec();
    body.extend(VersionedDescriptor::new(effects).to_bytes());
    block(*b"lfx2", body)
}

fn enumeration(kind: &str, value: &str) -> Value {
    Value::Enumerated {
        type_id: Id::new(kind),
        value: Id::new(value),
    }
}

fn unit(unit: &[u8; 4], value: f64) -> Value {
    Value::UnitFloat { unit: *unit, value }
}

fn block(key: [u8; 4], mut body: Vec<u8>) -> TaggedBlock {
    if !body.len().is_multiple_of(2) {
        body.push(0);
    }
    TaggedBlock::new(key, body)
}
