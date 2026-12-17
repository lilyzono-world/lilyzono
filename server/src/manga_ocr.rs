use std::{
    ffi::{CStr, c_char},
    fs,
    path::Path,
    ptr, slice,
};

use super::native_onnx::{environment, resample_axis, session};
use ort::{session::Session, value::Tensor};

const SIZE: usize = 224;
const START: i64 = 2;
const END: usize = 3;
const SPECIAL: usize = 5;
const MAX_TOKENS: usize = 120;

pub struct MangaOcr {
    encoder: Session,
    decoder: Session,
    vocab: Vec<String>,
}

impl MangaOcr {
    fn open(
        runtime: &Path,
        models: &Path,
        threads: usize,
        gpu: bool,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let env = environment(runtime)?;
        let vocab = fs::read_to_string(models.join("vocab.txt"))?
            .lines()
            .map(str::to_owned)
            .collect();
        let encoder = session(&env, &models.join("encoder_model.onnx"), threads, gpu)?;
        let decoder = session(&env, &models.join("decoder_model.onnx"), threads, gpu)?;
        Ok(Self {
            encoder,
            decoder,
            vocab,
        })
    }

    fn recognize(
        &mut self,
        pixels: &[u8],
        width: usize,
        height: usize,
        bounds: &[i32; 4],
    ) -> Result<String, ort::Error> {
        let Some(pixels) = model_input(pixels, width, height, bounds) else {
            return Ok(String::new());
        };
        let input = Tensor::from_array(([1, 3, SIZE, SIZE], pixels))?;
        let features = self.encoder.run(ort::inputs!["pixel_values" => input])?;
        let mut ids = vec![START];
        for _ in 0..MAX_TOKENS {
            let prefix = Tensor::from_array(([1, ids.len()], ids.clone()))?;
            let logits = self.decoder.run(
                ort::inputs!["input_ids" => prefix, "encoder_hidden_states" => &features[0]],
            )?;
            let (shape, scores) = logits[0].try_extract_tensor::<f32>()?;
            let count = shape.last().copied().unwrap_or(0) as usize;
            if count == 0 || count > scores.len() {
                return Err(ort::Error::new("Invalid MangaOCR logits shape"));
            }
            let last = &scores[scores.len() - count..];
            let mut best = 0;
            for candidate in 1..last.len() {
                if last[candidate] > last[best] {
                    best = candidate;
                }
            }
            if best == END {
                break;
            }
            ids.push(best as i64);
        }
        let mut text = String::new();
        for token in ids
            .into_iter()
            .skip(1)
            .map(|id| id as usize)
            .filter(|&id| id >= SPECIAL)
        {
            let entry = self
                .vocab
                .get(token)
                .ok_or_else(|| ort::Error::new("Unknown MangaOCR token"))?;
            text.push_str(&entry.replace("##", ""));
        }
        Ok(text)
    }
}

fn model_input(pixels: &[u8], width: usize, height: usize, bounds: &[i32; 4]) -> Option<Vec<f32>> {
    let [left, top, right, bottom] = bounds.map(i64::from);
    if left >= right || top >= bottom {
        return None;
    }
    let pad_x = ((right - left) as f64 * 0.06) as i64 + 2;
    let pad_y = ((bottom - top) as f64 * 0.06) as i64 + 2;
    let x = (left - pad_x).clamp(0, width as i64) as usize;
    let y = (top - pad_y).clamp(0, height as i64) as usize;
    let w = ((right + pad_x).clamp(0, width as i64) as usize).checked_sub(x)?;
    let h = ((bottom + pad_y).clamp(0, height as i64) as usize).checked_sub(y)?;
    if w == 0 || h == 0 {
        return None;
    }
    let gray = |row, column| {
        let at = ((y + row) * width + x + column) * 3;
        let [b, g, r] = [pixels[at], pixels[at + 1], pixels[at + 2]].map(u32::from);
        f64::from((r * 9798 + g * 19235 + b * 3735 + 16384) >> 15)
    };
    let rows = resample_axis(h, SIZE);
    let columns = resample_axis(w, SIZE);
    let mut plane = Vec::with_capacity(SIZE * SIZE);
    for (y0, y1, dy) in rows {
        for &(x0, x1, dx) in &columns {
            let upper = gray(y0, x0) * (1.0 - dx) + gray(y0, x1) * dx;
            let lower = gray(y1, x0) * (1.0 - dx) + gray(y1, x1) * dx;
            let pixel = (upper * (1.0 - dy) + lower * dy).round_ties_even() as f32;
            plane.push((pixel / 255.0 - 0.5) / 0.5);
        }
    }
    Some(plane.repeat(3))
}

/// # Safety
/// Both paths must be pointers to nul-terminated UTF-8 strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_ocr_open(
    runtime: *const c_char,
    model_dir: *const c_char,
    threads: usize,
    gpu: bool,
) -> *mut MangaOcr {
    if runtime.is_null() || model_dir.is_null() {
        return ptr::null_mut();
    }
    let paths = unsafe {
        (
            CStr::from_ptr(runtime).to_str(),
            CStr::from_ptr(model_dir).to_str(),
        )
    };
    let (Ok(runtime), Ok(model_dir)) = paths else {
        return ptr::null_mut();
    };
    MangaOcr::open(Path::new(runtime), Path::new(model_dir), threads, gpu)
        .map_or(ptr::null_mut(), |ocr| Box::into_raw(Box::new(ocr)))
}

/// # Safety
/// Must be called once on the handle from lilyzono_ocr_open, with no active read.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_ocr_free(handle: *mut MangaOcr) {
    if !handle.is_null() {
        drop(unsafe { Box::from_raw(handle) });
    }
}

/// # Safety
/// The handle must be live and exclusively borrowed. The caller supplies a
/// packed BGR image, four box coordinates, and an independent output buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_ocr_read(
    handle: *mut MangaOcr,
    image: *const u8,
    width: usize,
    height: usize,
    bounds: *const [i32; 4],
    output: *mut u8,
    capacity: usize,
) -> isize {
    if handle.is_null() || image.is_null() || bounds.is_null() || output.is_null() {
        return -1;
    }
    let Some(len) = width
        .checked_mul(height)
        .and_then(|n| n.checked_mul(3))
        .filter(|&n| n <= isize::MAX as usize)
    else {
        return -1;
    };
    let image = unsafe { slice::from_raw_parts(image, len) };
    let Ok(text) = (unsafe { &mut *handle }).recognize(image, width, height, unsafe { &*bounds })
    else {
        return -1;
    };
    if text.len() > capacity {
        return -1;
    }
    unsafe { ptr::copy_nonoverlapping(text.as_ptr(), output, text.len()) };
    text.len() as isize
}
